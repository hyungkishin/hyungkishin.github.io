---
title: "PG 응답 지연이 다른 API로 전파되는 문제"                                                                                                                                                                                                                                                             
description: "PG 응답이 늦어 기다리기를 멈췄는데 결제는 이미 승인됐을 수 있다. 요청을 빨리 끝내면서도 결제 상태를 다시 확인하는 방법이 필요했다."
date: 2026-03-20                                                                                                                                                                                                                                                                                                   
update: 2026-12-07
tags:                                                                                                                                                                                                                                                                                                              
- Resilience4j                                          
- Timeout
- CircuitBreaker                                                                                                                                                                                                                                                                                                 
- Retry
- 트랜잭션분리                                                                                                                                                                                                                                                                                                   
- 결제                                                  
- 장애전파
- Spring
- loopers
- technical-writing
---

PG가 3초 동안 답하지 않으면 고객은 결제 결과를 기다립니다. 그런데 같은 순간 상품 목록까지 늦어진다면 두 요청은 어디에서 만나는 걸까요?

## 결제 응답을 기다리는 동안 누가 DB 커넥션을 쓰고 있을까?

이 예제의 결제 코드는 동기 HTTP 호출을 사용합니다. 트랜잭션 안에서 DB를 조회한 다음 PG를 호출하면, 요청 스레드는 PG의 답을 기다리는 동안 이미 빌린 DB 커넥션도 쥐고 있습니다.

그림의 위쪽에서는 결제 요청만 기다립니다. 풀에 있던 커넥션을 모두 빌려 가면 아래쪽의 상품 조회, 주문 목록, 쿠폰 발급도 DB에 들어갈 차례를 기다립니다.

```mermaid
flowchart TD
    A["⏳ PG 응답 지연 3초+"] --> B["🧵 thread 블로킹"]
    B --> C["🔗 thread가 DB 커넥션 점유 중"]
    C --> D["📈 요청 누적"]
    D --> E["💀 커넥션풀 고갈<br/>HikariCP 10~20개"]
    E --> F["상품 조회 대기"]
    E --> G["주문 목록 대기"]
    E --> H["쿠폰 발급 대기"]
    F & G & H --> I["🔥 전체 서비스 장애"]

    style A fill:#1a1a2e,color:#e0e0e0
    style B fill:#16213e,color:#e0e0e0
    style C fill:#16213e,color:#e0e0e0
    style D fill:#0f3460,color:#e0e0e0
    style E fill:#533483,color:#e0e0e0
    style F fill:#4a4a4a,color:#e0e0e0
    style G fill:#4a4a4a,color:#e0e0e0
    style H fill:#4a4a4a,color:#e0e0e0
    style I fill:#e94560,color:#ffffff
```

PG가 곧바로 오류를 돌려주면 이 코드도 처리를 끝내고 커넥션을 반환합니다. 응답이 지연되면 기다리는 요청들이 풀에 쌓입니다. 기다리는 시간을 줄이는 일과 실제 승인이 났는지 확인하는 일은 이때부터 따로 풀어야 합니다.

PG에서는 카드 승인을 마쳤는데 우리 서버에는 기한 안에 응답이 오지 않았다고 해 볼게요. 이때 주문을 실패로 기록하면 고객은 결제까지 하고도 서비스를 이용할 수 없습니다.

그래서 PG 응답을 몇 초까지 기다릴지, 그 시간이 지나면 승인 여부를 어떻게 확인할지 나눠서 정했습니다.

---

## 그러면 얼마나 빨리 끊어야 할까요?

```yaml
payment.pg:
  connect-timeout: 1000   # TCP 연결 수립까지 허용하는 시간
  read-timeout: 3000      # PG 응답을 기다리는 최대 시간
```

PG 정상 응답이 100~500ms인 상황에서, read-timeout을 어디에 놓을지가 첫 번째 판단이었습니다.

```mermaid
flowchart LR
    T1["⏱️ 1초"] -->|"PG 부하 시 700ms~1초 구간<br/>정상 요청도 잘림"| R1["❌ 멀쩡한 결제가 실패"]
    T3["⏱️ 3초"] -->|"정상 응답 500ms의 6배<br/>안 오면 비정상 판단"| R3["✅ 채택"]
    T10["⏱️ 10초"] -->|"200 threads 전부 블로킹<br/>10초간 서버 먹통"| R10["❌ 서버가 먼저 죽음"]

    style T1 fill:#1a1a2e,color:#e0e0e0
    style T3 fill:#1a1a2e,color:#e0e0e0
    style T10 fill:#1a1a2e,color:#e0e0e0
    style R1 fill:#e94560,color:#ffffff
    style R3 fill:#2d6a4f,color:#ffffff
    style R10 fill:#e94560,color:#ffffff
```

1초로 제한하면 정상 요청도 실패할 수 있고, 10초 동안 대기하면 서버 자원 점유가 길어질 수 있습니다.

3초를 타협의 기준으로 잡았습니다.

이 3초는 우리 서버가 PG를 기다리는 기한입니다. 시간이 끝나도 PG에서 승인 절차까지 멈추지는 않아요.

> **포기한 것**: PG가 2.8초에 승인을 완료했지만 응답이 3.1초에 도착하는 경우, 이 응답은 버려집니다.
> 유저 입장에서는 결제가 됐는데 주문이 안 잡히는 상황이 생길 수 있습니다.

그런데 3초 만에 끊었다고 해서 바로 실패로 확정하기엔 아쉬웠습니다.
네트워크가 순간적으로 흔들린 거라면, 한 번 더 시도하면 성공할 수도 있기 때문이에요.

> 그래서 재시도를 고민했습니다.

---

## 끊었는데, 다시 시도해야 할까?

처음에는 결제 요청(POST)에도 Retry를 걸었습니다.

재시도가 안전하려면 두 번째 요청이 첫 요청과 같은 결제로 처리돼야 합니다. PG가 orderId로 중복을 알아본다면, 같은 orderId를 두 번 보내도 결제는 1건이어야 하죠.

![결제 대행 창구 직원이 같은 orderId가 적힌 요청서 두 장을 받아 장부에 결제 두 줄을 따로 적는다.](./scene-duplicate-ledger-rows.webp)

그런데 PG 시뮬레이터에 같은 orderId로 요청을 두 번 보내보니, **별도 결제건이 2건 생겼습니다.**  

> PG가 멱등하지 않은 겁니다.

```mermaid
flowchart TD
    A["PG 호출 실패"] --> B{어떤 호출인가?}

    B -->|"POST 결제 요청"| C["💳 PG가 멱등하지 않음<br/>같은 orderId로 2건 생성"]
    C --> D["❌ Retry 적용하면<br/>중복 결제 발생"]

    B -->|"GET 상태 조회"| E["🔍 부작용 없는 조회<br/>몇 번 호출해도 안전"]
    E --> F["✅ Retry 적용 가능"]

    style A fill:#1a1a2e,color:#e0e0e0
    style B fill:#0f3460,color:#e0e0e0
    style C fill:#16213e,color:#e0e0e0
    style D fill:#e94560,color:#ffffff
    style E fill:#16213e,color:#e0e0e0
    style F fill:#2d6a4f,color:#ffffff
```

그래서 **결제 요청(POST)에서는 Retry를 제거**하고, **조회(GET)에만 적용**했습니다.

```yaml
resilience4j.retry.instances.pgQueryRetry:   # 조회 전용
  max-attempts: 2
  wait-duration: 1s
  retry-exceptions:
    - org.springframework.web.client.ResourceAccessException
    - java.io.IOException
```

결제 요청이 실패하면 재시도 대신 PENDING 상태를 유지하고, 복구 스케줄러가 PG에 확인하는 방식으로 대응합니다.

> **포기한 것**: 네트워크가 순간적으로 끊겨서 1초 뒤에 재시도하면 성공했을 결제도,
> 재시도 없이 PENDING으로 남습니다. 대신 중복 결제는 발생하지 않습니다.

> 그러면 결제 요청이 계속 실패하는 상황에서, 다음 요청도 PG에 보내는 게 맞을까요?

---

## 계속 실패하는데, 계속 보내야 할까?

여기서 한 가지 더 고려할 게 있었습니다.

결제 서킷이 열리면 PG 호출이 차단됩니다.   
하지만 **복구 스케줄러가 PG에 상태를 조회하는 것까지 막히면 안 됩니다.**  
결제가 안 되는 건 괜찮지만,   

이미 접수된 결제의 결과를 확인하지 못하면 PENDING/REQUESTED 상태가 영원히 남게 됩니다.

그래서 서킷브레이커를 **결제(pgRequest)와 조회(pgQuery)로 분리**했습니다.

```yaml
resilience4j.circuitbreaker.instances:
  pgRequest:                              # 결제 요청 전용
    sliding-window-size: 10
    minimum-number-of-calls: 10           # 생략해도 COUNT_BASED 창에서는 창 크기 10이 쓰임
    failure-rate-threshold: 70
    wait-duration-in-open-state: 10s
    permitted-number-of-calls-in-half-open-state: 3
    slow-call-duration-threshold: 3s
    slow-call-rate-threshold: 60
    automatic-transition-from-open-to-half-open-enabled: true
  pgQuery:                                # 조회 전용
    sliding-window-size: 10
    minimum-number-of-calls: 10
    failure-rate-threshold: 70
    wait-duration-in-open-state: 30s      # 조회는 관대하게
    permitted-number-of-calls-in-half-open-state: 3
    slow-call-duration-threshold: 3s
    slow-call-rate-threshold: 60
    automatic-transition-from-open-to-half-open-enabled: true
```

```mermaid
flowchart LR
    subgraph "pgRequest 서킷 (OPEN)"
        A["POST 결제 요청"] --> B["🚫 차단<br/>즉시 fallback"]
    end

    subgraph "pgQuery 서킷 (CLOSED)"
        C["GET 상태 조회"] --> D["✅ 통과<br/>복구 스케줄러 동작"]
    end

    style A fill:#1a1a2e,color:#e0e0e0
    style B fill:#e94560,color:#ffffff
    style C fill:#1a1a2e,color:#e0e0e0
    style D fill:#2d6a4f,color:#ffffff
```

서킷을 하나로 묶으면 결제 실패가 조회까지 차단합니다. 복구 자체가 불가능해지는 구조였습니다.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> CLOSED

    CLOSED --> OPEN: 최근 10건 중 실패 70%+<br/>또는 3초 초과 호출 60% 이상
    OPEN --> HALF_OPEN: 10초 경과 (자동 전이)
    HALF_OPEN --> CLOSED: 시험 3건 실패율 70% 미만<br/>이고 느린 호출 60% 미만
    HALF_OPEN --> OPEN: 시험 3건 실패율 70%+<br/>또는 느린 호출 60%+

    note right of CLOSED: ✅ 정상 운영<br/>PG 호출 허용
    note right of OPEN: 🚫 차단<br/>PG 호출 없이 즉시 fallback<br/>PG 응답 대기 없음
    note right of HALF_OPEN: 🔎 탐색<br/>3건만 PG로 보내서<br/>복구 여부 확인
```

HALF_OPEN에서도 시험 3건을 모두 받은 뒤 같은 기준으로 판정합니다. 3건 중 1건만 실패하고 세 호출 모두 3초 안에 끝났다면, 실패율은 약 33%이고 느린 호출은 없어서 서킷이 닫혀요. 실패율로 다시 열리려면 3건이 모두 실패해야 합니다. 느린 호출은 2건(67%)이면 다시 열립니다.

| 설정 | 값 | 왜 이 값인가 |
|------|-----|-------------|
| sliding-window | 10 | 100으로 잡으면 50건 터지는 동안 계속 보내게 됩니다 |
| minimum-number-of-calls | 10 | 창 크기와 같게 적었습니다. 생략해도 COUNT_BASED 창에서는 기본값 100 대신 창 크기 10이 쓰입니다 |
| failure-rate-threshold | 70% | PG 기본 실패율 40%에서 30%p 여유. 50%면 평소에도 서킷이 열릴 수 있습니다. 70%도 10건 중 7건이 실패하면 열립니다 |
| slow-call-threshold | 3초 / 60% | 호출 시간이 3초를 넘은 비율입니다. read-timeout은 네트워크 읽기 대기에 별도로 걸립니다 |
| pgRequest wait-duration | 10초 | 결제는 빠르게 복구 시도해야 합니다 |
| pgQuery wait-duration | 30초 | 조회는 관대하게. 복구 스케줄러가 계속 시도할 수 있도록 |
| automatic-transition | true | 트래픽 없는 시간대에도 HALF_OPEN 전이가 되도록 |

임계값은 '이상'으로 비교합니다. 평소 실패율이 40%여도 최근 10건이라는 작은 표본에서는 7건이 실패할 수 있어요. 호출마다 실패할 확률이 40%로 서로 독립이라고 가정하면, 10건 중 7건 이상이 실패할 확률은 약 5.5%입니다. 같은 가정에서 50% 임계값(5건 이상)은 약 37%예요. 창은 호출마다 한 칸씩 밀리며 다시 판정하니, 호출이 많으면 그런 10건을 만날 수 있습니다. 70%는 50%보다 덜 열리게 하는 값이지, 평시에 열리지 않는다는 보장은 아닙니다.

> **포기한 것**: CB OPEN 10초 동안 들어오는 모든 결제는, PG가 50%는 성공시키고 있었더라도 시도조차 하지 않고 실패합니다.

한 가지가 더 있죠.  
CircuitBreaker는 "언제 차단할지"를 결정합니다.  
하지만 CLOSED 상태에서 "동시에 몇 건까지 보낼지"는 제한하지 않습니다.

PG가 3초씩 느려지기 시작하면,   
서킷이 열리기 전까지 많은 요청이 한꺼번에 PG로 향할 수 있습니다.

이걸 막으려면 Bulkhead를 앞에 두어 동시 PG 호출 수를 제한해야 합니다.  
이번에는 적용하지 않았지만, PG사가 동시 연결 제한을 걸고 있다면 필수.

> **포기한 것**: Bulkhead 없이는 서킷이 열리기 전까지 동시 PG 호출 수에 제한이 없습니다. PG가 느려지는 초기 구간에서 thread가 한꺼번에 묶일 수 있습니다.

timeout, retry, circuit breaker, bulkhead까지.  
"언제 끊을지, 뭘 재시도할지, 언제 안 보낼지"는 정해졌습니다.

그런데, 아직 하나 찜찜한 부분이 남았습니다.  

> timeout이 났을 때, 이걸 "실패"로 봐도 되는 것인지.

---

## timeout이 났는데, 이걸 실패로 봐도 될까요?

timeout이 발생했을 때, 실제 결과는 세 가지 중 하나입니다.

```mermaid
flowchart LR
    T["⏳ timeout 발생"] --> A["PG가 요청을<br/>받기 전에 끊김"]
    T --> B["PG가 받았지만<br/>아직 처리 중"]
    T --> C["PG가 처리 완료했지만<br/>응답만 못 보냄"]

    A --> R1["✅ 결제 안 됨"]
    B --> R2["⚠️ 결제 될 수도 있음"]
    C --> R3["🔥 이미 돈 빠짐"]

    style T fill:#1a1a2e,color:#e0e0e0
    style A fill:#16213e,color:#e0e0e0
    style B fill:#16213e,color:#e0e0e0
    style C fill:#16213e,color:#e0e0e0
    style R1 fill:#2d6a4f,color:#ffffff
    style R2 fill:#b8860b,color:#ffffff
    style R3 fill:#e94560,color:#ffffff
```

우리 쪽에서는 이 셋을 구분할 방법이 없습니다. 아는 건 하나뿐입니다. 

> **"모른다..."**

이 "모름"을 FAILED로 확정하면, 세 번째 경우가 문제가 됩니다.

PG는 카드사 승인을 완료하고 돈을 빼간 상태인데, 우리는 "실패"라고 확정한 겁니다.
PG에서 뒤늦게 콜백이 와도 Payment가 이미 FAILED(최종 상태)이므로 무시됩니다.
유저는 돈이 빠졌는데 "결제 실패"를 보게 됩니다.

그래서 이 서비스에서는 fallback이든 예외든, **결과를 모르면 PENDING을 유지**하도록 했습니다.

```mermaid
flowchart TD
    A["PG 호출 실패/timeout"] --> B{PG가 결과를 줬는가?}

    B -->|"CB OPEN / 로컬 검증 실패<br/>PG에 안 보냄이 확실"| C["Payment → PENDING 유지<br/>복구 스케줄러에 위임"]

    B -->|"timeout / 네트워크 예외<br/>보냈을 수도 있지만 결과 모름"| C

    C --> E["🕐 복구 스케줄러가<br/>orderId로 PG 조회"]

    E --> F{"PG에 거래 있나?"}
    F -->|"있음"| G["✅ txKey 받아서<br/>결과 반영"]
    F -->|"없음"| H["FAILED 전이<br/>사용자 재시도 가능"]

    style A fill:#1a1a2e,color:#e0e0e0
    style B fill:#0f3460,color:#e0e0e0
    style C fill:#533483,color:#e0e0e0
    style E fill:#0f3460,color:#e0e0e0
    style F fill:#4a4a4a,color:#e0e0e0
    style G fill:#2d6a4f,color:#ffffff
    style H fill:#2d6a4f,color:#ffffff
```

이 서비스에서는 PG에 보냈는지 안 보냈는지 확실하지 않으면 PENDING을 유지합니다.
복구 스케줄러가 orderId로 PG에 직접 물어보고, 거래가 있으면 반영하고, 없으면 그때 FAILED로 전이시킵니다.
콜백이 먼저 오면 그때 결과를 반영합니다. 콜백까지 놓치면 5분이 지난 뒤에야 스케줄러의 조회 대상이 돼요.

> PG에 보내는 orderId는 주문 ID 그대로가 아니라 `{날짜}_{주문ID}_{결제ID}` 조합키로 만들었습니다.
> 예를 들면 `20260320_000001_42` 같은 형태입니다.
>
> 같은 주문에 대해 재결제를 하더라도 결제ID가 다르기 때문에 PG에 고유한 키로 들어가고,
> 복구 조회 시에도 정확히 해당 결제 시도 1건만 매칭됩니다.  

결과를 모르면 PENDING으로 남기고, 복구 스케줄러가 나중에 확인하는 구조입니다.
이게 가능하려면 PG 호출이 트랜잭션 밖에 있어야 합니다.

> 이 시점이, 트랜잭션을 쪼개야 하는 타이밍 이였습니다.

---

## 그런데 왜 트랜잭션을 쪼갰을까요?

앞에서 PG 지연이 thread를 묶고, thread가 DB 커넥션을 묶는 문제를 이야기했습니다.

해당 문제를 끊으려면 PG 호출 시점에 DB 커넥션을 잡고 있지 않아야 합니다.

`@Transactional` 범위 안에서 DB 접근이 먼저 발생하면,    
이후 PG 응답을 기다리는 동안 JDBC 커넥션이 트랜잭션 종료 시점까지 점유될 수 있습니다.  

그래서 트랜잭션을 세 조각으로 쪼개는 방식을 택했습니다.

```mermaid
sequenceDiagram
    participant UC as RequestPaymentUseCase<br/>(트랜잭션 없음)
    participant TxSvc as PaymentTransaction<br/>Service
    participant DB as MySQL
    participant PG as PG 시뮬레이터

    rect rgb(40, 60, 90)
        Note over TxSvc,DB: 🟦 트랜잭션 #1 (~10ms)
        UC->>TxSvc: createPendingPayment()
        TxSvc->>DB: 주문 검증 + Payment INSERT(PENDING)
        TxSvc-->>UC: {paymentId, amount}
        Note over DB: ✅ 커밋. 커넥션 반환.
    end

    rect rgb(90, 50, 30)
        Note over UC,PG: 🟧 트랜잭션 밖: 최대 3초 (Retry 없음)
        UC->>PG: requestPayment()
        PG-->>UC: {transactionKey} 또는 실패
        Note over UC: DB 커넥션 점유 없음
    end

    rect rgb(30, 70, 50)
        Note over TxSvc,DB: 🟩 트랜잭션 #2 (~10ms)
        UC->>TxSvc: markRequested() 또는 markFailed()
        TxSvc->>DB: UPDATE payment
        Note over DB: ✅ 커밋. 커넥션 반환.
    end
```

| 어떻게 묶느냐 | DB 커넥션 점유 시간 | 리스크 |
|--------------|-------------------|--------|
| 하나의 트랜잭션 | 최대 3초+ | 10건이면 커넥션풀이 바닥나고 전체 장애 |
| 쪼갠 트랜잭션 | ~20ms | 트랜잭션 #1 커밋 후 서버 종료 시 PENDING 고착 |

커넥션풀 고갈은 **전체 서비스 장애**이고, PENDING 고착은 **해당 주문 1건의 문제**입니다.   
둘 중 어떤 리스크를 안을지는 선택의 여지가 없었습니다.

트랜잭션을 쪼갰으니 Payment가 PENDING이나 REQUESTED로 한동안 남을 수 있습니다.
이걸 언제 최종 확정하느냐가 다음 문제.

> PG가 콜백을 보내주면 좋겠지만, 콜백이 안 오면 어떻게 되나 ?

---

## 콜백이 안 오면 어떻게 될까 ?

PG는 비동기로 결제를 처리한 뒤 콜백으로 결과를 보내주는데,    
콜백은 안 올 수도 있습니다.  

네트워크 장애, 서버 다운, PG 버그 등 이유는 다양합니다.

콜백에 100% 의존하면 결과를 영원히 모르는 건이 생기기 때문에,  
콜백은 "빠른 경로"로만 보고 **복구 스케줄러를 안전망으로 두었습니다.**

```mermaid
flowchart TD
    PG["🏦 PG가 결과 확정"] --> CB["📨 콜백 전송<br/>수초 내"]
    PG -.->|"콜백 유실 시"| MISS["❓ 결과를 모르는 상태"]

    MISS --> SCH["🕐 복구 스케줄러 1분 주기<br/>PENDING/REQUESTED + 5분 경과 건"]
    SCH --> QUERY["🔎 PG에 직접 상태 조회"]

    CB --> LOCK["🔒 SELECT FOR UPDATE"]
    QUERY --> LOCK
    LOCK --> CHECK{"isTerminal?"}
    CHECK -->|"Yes"| SKIP["무시 (멱등)"]
    CHECK -->|"No"| APPLY["✅ 상태 전이"]

    style PG fill:#1a1a2e,color:#e0e0e0
    style CB fill:#2d6a4f,color:#ffffff
    style SCH fill:#0f3460,color:#e0e0e0
    style MISS fill:#533483,color:#e0e0e0
    style QUERY fill:#0f3460,color:#e0e0e0
    style LOCK fill:#4a4a4a,color:#e0e0e0
    style CHECK fill:#4a4a4a,color:#e0e0e0
    style SKIP fill:#4a4a4a,color:#e0e0e0
    style APPLY fill:#2d6a4f,color:#ffffff
```

5분이라는 기준은 PG 비동기 처리 최대 5초에 콜백 지연까지 감안하여 설정하였어요.     
1분이면 PG가 아직 처리 중인 건을 조회하게 되고,     
10분이면 사용자가 너무 오래 기다리게 되기 때문에.

콜백 중복이나 콜백과 스케줄러가 동시에 같은 건을 처리하려는 경우를 방어하기 위해 `SELECT FOR UPDATE` + `isTerminal()` 체크를 두었습니다.  
먼저 도착한 쪽이 처리하고, 나중 쪽은 무시하는 방식입니다.

> **포기한 것**: 콜백이 오지 않으면 REQUESTED 상태가 적어도 5분 지속됩니다.
> 스케줄러가 1분마다 5분이 지난 건을 찾으니, 서버가 떠 있어도 첫 복구 조회는 대략 5~6분 뒤에 나갑니다. 그 조회가 실패하면 다음 주기로 밀려 결과 확정은 더 늦어집니다.
> 유저 입장에서는 "결제 버튼 눌렀는데 아무 반응이 없는" 상태가 그동안 이어질 수 있습니다.

여기까지의 판단들이 결국 Payment의 상태 설계로 모이게 됩니다.

---

## Payment 상태 설계

```mermaid
stateDiagram-v2
    [*] --> PENDING: Payment.create()

    PENDING --> REQUESTED: PG가 transactionKey 발급
    PENDING --> FAILED: 복구 스케줄러 PG 조회 → 거래 없음
    PENDING --> SUCCESS: 복구 스케줄러 orderId 조회 → 성공

    REQUESTED --> SUCCESS: 콜백 또는 복구 스케줄러
    REQUESTED --> FAILED: 콜백 또는 복구 스케줄러

    SUCCESS --> [*]
    FAILED --> [*]
```

| 상태 | 의미 | Order 영향 |
|------|------|-----------|
| `PENDING` | PG에 보냈는지조차 모릅니다 | 없음 |
| `REQUESTED` | PG가 접수했습니다. 결과는 모릅니다 | 없음 |
| `SUCCESS` | 결제 확정 | **Order → COMPLETED** |
| `FAILED` | 해당 결제 시도는 종료. 같은 주문에 새 결제 생성은 가능 | 없음 (Order는 PENDING 유지) |

SUCCESS일 때만 Order가 COMPLETED.  
FAILED여도 Order는 PENDING 유지. 다른 카드로 다시 시도할 수 있게.

---

## 트레이드오프 전체 정리 !

| 결정 | 얻은 것 | 포기한 것 |
|------|---------|----------|
| read-timeout 3초 | thread 점유 최소화 | 3초 이후 도착한 PG 성공 응답은 버림 |
| 결제 POST에 Retry 미적용 | 중복 결제 방지 | 네트워크 순단 시 재시도 없이 PENDING 유지 |
| 조회 GET에만 Retry (max-attempts 2 = 재시도 1회) | 복구 스케줄러 안정성 확보 | PG 500이 순간 부하여도 재시도 안 함 |
| 서킷 인스턴스 분리 (pgRequest/pgQuery) | 결제 서킷 열려도 복구 조회 가능 | 인스턴스 2개 관리 비용 |
| CB threshold 70% (PG 실패율 40% + 30%p 여유) | 정상 운영 중 서킷이 열릴 가능성을 50%보다 낮춤 | 실패율로는 10건 중 7건부터 차단. 3초를 넘긴 호출이 6건이면 실패가 적어도 차단 |
| fallback 시 PENDING 유지 + orderId 복구 | PG 성공 건 유실 방지 | 콜백이 없으면 첫 복구 조회 대상까지 5분 |
| 트랜잭션 분리 | DB 커넥션풀 보호 | PENDING 고착 가능성 |
| 5분이 지난 미확정 건을 1분마다 조회 | 콜백 유실 보상 | 첫 조회까지 대략 5~6분, 조회가 실패하면 더 늦음 |

---

## 그래서, 무엇을 포기하고 무엇을 지켰나?

PG가 느려지면 thread가 묶이고, thread가 DB 커넥션을 쥔 채로 남아있기 때문에 결제와 상관없는 API까지 응답에 실패합니다.

그래서 3초에 끊고, 결제 POST는 PG가 멱등하지 않아 재시도하지 않았고, 실패가 쌓이면 서킷을 열어 아예 안 보내도록 했습니다.

결과를 모르는 경우에는 PENDING으로 놔두고 복구 스케줄러가 나중에 PG에 직접 확인하는 방식을 택했습니다.  

트랜잭션을 쪼개서 PG 호출 동안 커넥션을 잡지 않도록 했고,   
서킷도 결제와 조회로 나눠서 결제가 실패해도 복구 조회는 가능하도록 했습니다.  

그동안 고객 화면에는 어떤 결과를 보여줘야 할까요? 콜백이 없으면 첫 복구 조회까지 승인 여부가 비어 있고, 결제 서킷이 열린 동안에는 PG가 절반은 성공시킬 수 있어도 새 결제 요청을 보낼 수 없습니다.

PG 하나 때문에 서비스 전체에서 응답이 실패하는 것보다는 낫지만, 이 미확정 구간은 프론트에서 polling이나 push로 풀어야 하는 영역이라 서버만으로는 줄이기 어렵습니다.

Bulkhead 도입, 결제 취소 API 연동, PENDING 체류 시간 단축은 다음으로 미뤄뒀습니다.

## 참고자료

- [Resilience4j 2.2.0, CircuitBreakerMetrics의 최소 호출 수와 임계값 비교](https://github.com/resilience4j/resilience4j/blob/v2.2.0/resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerMetrics.java#L40-L51)
- [Resilience4j CircuitBreaker 문서: 상태 전이 조건](https://resilience4j.readme.io/docs/circuitbreaker)

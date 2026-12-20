---
title: "큐 거부가 0건이면 알림도 전부 나간 걸까?"
description: "배치 직후 리스너 작업 5,235건이 거부됐다. 같은 배치를 다시 돌려 거부가 0건이 되면, 모든 알림이 도착했다고 할 수 있을까?"
date: 2026-05-02
update: 2026-11-15
tags:
- 장애회고
- Outbox
- VirtualThreads
- TolerantReader
- 이벤트유실
- Kafka
- Spring
---

배치 한 번으로 워크플로우 상태 2,100건을 바꿨다. 직후 두 차례에 걸쳐 리스너 작업 5,235건이 거부됐다. 거부된 작업 중에는 이 장애를 우리에게 알려 줄 알림도 있었다.

사람이 알아챈 건 배치를 시작하고 24분 뒤였다.

| 시각 (KST) | 구분 | 이벤트 |
|---|---|---|
| 13:07 | 시작 | 배치 실행. DB 상태 일괄 변경 (2,100건) |
| 13:10 | 1차 장애 | 이벤트 처리 큐 소진, 2,618건 거부 |
| 13:19 | 연쇄 | 알림 전송 실패 61건 |
| 13:21 | 2차 장애 | 큐 소진 2차, 2,617건 추가 거부 |
| 13:24 | 다른 서버 | 첫 500 에러 (사용자 접근) |
| 13:31 | 탐지 | system alert 인지. **탐지까지 24분.** |
| 14:09 | 복구 | 영향 서버 재배포 완료 |

13시 7분에 시작해서 영향 서버의 재배포가 끝난 14시 9분까지 62분이었다. 이 기록에서 자꾸 눈이 간 건 13시 31분이다. 왜 그때까지 모르고 있었을까.

## 알림도 같은 executor를 썼다

서버는 `admin-api`, `app-api`, `core-domain` 세 대였고 같은 workflow status enum에 의존했다. 새 상태 `EXPIRED_AUTO`를 배포하면서 `admin-api`에만 반영하고 나머지 둘을 빠뜨렸다. 그 상태에서 배치가 시작됐다.

![BEFORE, 장애 발생 시 흐름](./01-before-incident-flow.svg)

```sql
UPDATE workflow
SET    workflow_status = 'EXPIRED_AUTO'
WHERE  id IN (...);   -- 50건씩 42회 = 2,100건
```

DB 상태 변경 자체는 성공했다. 하지만 상태 하나가 바뀔 때마다 Slack 알림, 분석, SMS 리스너가 각각 태스크를 넣었다. DB를 바꾸는 일과 이벤트를 발행하는 일은 분리돼 있었고, 이벤트가 남는 곳은 in-memory executor 큐뿐이었다.

```text
2,100건 × 3 리스너 = 최대 6,300 태스크 -> 수십 초 안에 executor 집중
  ├─ WorkflowSlackListener
  ├─ WorkflowAnalyticsListener
  └─ WorkflowSmsListener
```

상태는 2,100건이지만 리스너 작업은 최대 6,300개다. 수십 초 안에 이 작업들이 들어간 executor에는 큐 크기와 스레드 수의 상한이 있었다.

```kotlin
ThreadPoolTaskExecutor().apply {
    corePoolSize  = N
    maxPoolSize   = M
    queueCapacity = K   // 큐가 차고 스레드 수도 M에 이르면 새 작업을 거부
}
```

둘 다 차면 새 작업을 거부한다. 거부한 작업을 다시 넣는 장치는 없었다. 2,618건과 2,617건을 더한 5,235건은 이 리스너 작업 수다. 한편 새 enum이 없는 서버에서는 `No enum constant WorkflowStatus.EXPIRED_AUTO`로 500 에러 9건이 발생했다.

![꽉 찬 분류함에서 넘친 봉투를 버리는데 그중 빨간 종이 찍힌 경보 봉투도 섞여 있고, 옆 사무실 운영자는 13시 31분까지 조용한 전화기 앞에 앉아 있다.](./scene-dropped-alarm-envelope.webp)

Slack 알림 리스너도 분석과 SMS가 사용하는 executor에 일을 넣고 있었다. 큐가 찼다는 사실을 알려야 하는 알림마저 같은 이유로 거부됐다. 24분 동안 우리가 알아채지 못한 데는 이 경로가 있었다.

## 다시 돌리니 거부가 0건이었다

우선 한도가 찼을 때 작업을 버리는 것부터 막기로 했다. virtual thread를 쓰는 `SimpleAsyncTaskExecutor`에 동시 실행 제한을 걸었다. 50개가 실행 중이면 자리가 날 때까지 호출자가 기다리도록 했다.

```kotlin
SimpleAsyncTaskExecutor("workflow-event-").apply {
    setVirtualThreads(true)
    concurrencyLimit = 50              // 초과 시 거부 대신 caller 블로킹
    setTaskTerminationTimeout(30_000L)
}
```

![큐 동작, BEFORE vs AFTER](./02-queue-before-after.svg)

| 항목 | BEFORE | AFTER (VT) |
|---|---|---|
| 큐 초과 시 동작 | 거부, 유실 | caller 블로킹, 지연 |
| 큐 거부 건수 | 5,235건 | 0 (같은 배치 재실행) |
| 배치 속도 | 빠름 | 외부 API 속도에 종속 |

같은 배치를 다시 실행하니 큐 거부가 0건이었다. 회의에서 성공이라는 말이 나왔고, 나도 고개를 끄덕였다.

retro 미팅에서 누군가 executor pod이 종료되면 안에 있던 태스크는 어떻게 되느냐고 물었다.

메모리에만 있으니 사라진다. 답하고 나니 조금 전의 0건이 다르게 보였다.

그 숫자는 작업을 거절하지 않았다는 뜻이었다. 상태 전이 2,100건마다 리스너 세 개가 끝까지 처리했는지는 별도로 맞춰 봐야 했다. pod이 내려갈 때 메모리에서 사라진 이벤트는 거부 횟수에 잡히지 않는다.

외부 API가 느려지면 기다리는 요청도 늘어난다. 거부하는 대신 기다리게 바꿨으니, 이제 그 대기량과 메모리 사용량을 봐야 했다. 배치 속도도 외부 API 속도에 묶인다.

<style>
.metric-fig{--fig-surface:#ffffff;--fig-ink:#0f172a;--fig-ink2:#334155;--fig-muted:#94a3b8;--fig-hair:#e6eaf1;--fig-baseline:#d0d7e2;--c-green:#16a34a;--c-greenink:#15803d;--c-red:#ef4444;--c-redink:#b91c1c;--c-blue:#2f6fed;--c-blueink:#1d4ed8;--c-amber:#d97706;--c-amberink:#b45309;margin:2.4em 0;border:1px solid var(--fig-hair);border-radius:18px;background:var(--fig-surface);padding:18px 20px 10px;overflow:hidden;box-shadow:0 1px 2px rgba(2,6,23,.05),0 14px 40px rgba(2,6,23,.09)}
.metric-fig svg{width:100%;height:auto;display:block;max-width:100%}
.metric-fig svg text{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace}
.metric-fig figcaption{font-size:13.5px;color:var(--fig-muted);line-height:1.6;padding:12px 2px 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.metric-fig figcaption b{color:var(--fig-ink2);font-weight:600}
@media (prefers-reduced-motion: reduce){.metric-fig svg animate,.metric-fig svg animateMotion{display:none}}
</style>

<figure class="metric-fig">
  <svg viewBox="0 0 660 240" role="img" aria-label="pod이 종료되면 메모리 큐의 이벤트는 증발하지만 outbox 테이블의 이벤트는 남아서 발송된다" xmlns="http://www.w3.org/2000/svg">
    <rect x="40" y="56" width="240" height="150" rx="12" fill="none" stroke="var(--fig-baseline)">
      <animate attributeName="stroke" values="var(--fig-baseline);var(--fig-baseline);#ef4444;var(--fig-baseline)" keyTimes="0;0.40;0.44;0.5" dur="8s" repeatCount="indefinite"/>
    </rect>
    <text x="160" y="44" font-size="11" fill="var(--fig-muted)" text-anchor="middle">executor pod (메모리 큐)</text>
    <text x="160" y="80" font-size="10.5" fill="var(--fig-muted)" text-anchor="middle">메모지</text>
    <rect x="64" y="92" width="190" height="20" rx="5" fill="var(--c-blue)" opacity="0"><animate attributeName="opacity" values="0;0;0.55;0.55;0;0" keyTimes="0;0.05;0.08;0.44;0.48;1" dur="8s" repeatCount="indefinite"/></rect><rect x="64" y="120" width="190" height="20" rx="5" fill="var(--c-blue)" opacity="0"><animate attributeName="opacity" values="0;0;0.55;0.55;0;0" keyTimes="0;0.09;0.12;0.44;0.48;1" dur="8s" repeatCount="indefinite"/></rect><rect x="64" y="148" width="190" height="20" rx="5" fill="var(--c-blue)" opacity="0"><animate attributeName="opacity" values="0;0;0.55;0.55;0;0" keyTimes="0;0.13;0.16;0.44;0.48;1" dur="8s" repeatCount="indefinite"/></rect><rect x="64" y="176" width="190" height="20" rx="5" fill="var(--c-blue)" opacity="0"><animate attributeName="opacity" values="0;0;0.55;0.55;0;0" keyTimes="0;0.17;0.2;0.44;0.48;1" dur="8s" repeatCount="indefinite"/></rect>
    <text x="160" y="140" font-size="12" fill="var(--c-redink)" text-anchor="middle" font-weight="800">pod 종료, 큐 유실
      <animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.46;0.5;0.96;1" dur="8s" repeatCount="indefinite"/>
    </text>
    <ellipse cx="492" cy="62" rx="110" ry="14" fill="none" stroke="var(--fig-baseline)"/>
    <path d="M382 62 V196 A110 14 0 0 0 602 196 V62" fill="none" stroke="var(--fig-baseline)"/>
    <text x="492" y="44" font-size="11" fill="var(--fig-muted)" text-anchor="middle">workflow_outbox (DB)</text>
    <rect x="404" y="96" width="176" height="18" rx="4" fill="var(--fig-baseline)" opacity="0"><animate attributeName="opacity" values="0;0;0.6;0.6;0" keyTimes="0;0.05;0.08;0.96;1" dur="8s" repeatCount="indefinite"/></rect><rect x="404" y="122" width="176" height="18" rx="4" fill="var(--fig-baseline)" opacity="0"><animate attributeName="opacity" values="0;0;0.6;0.6;0" keyTimes="0;0.09;0.12;0.96;1" dur="8s" repeatCount="indefinite"/></rect><rect x="404" y="148" width="176" height="18" rx="4" fill="var(--fig-baseline)" opacity="0"><animate attributeName="opacity" values="0;0;0.6;0.6;0" keyTimes="0;0.13;0.16;0.96;1" dur="8s" repeatCount="indefinite"/></rect><rect x="404" y="174" width="176" height="18" rx="4" fill="var(--fig-baseline)" opacity="0"><animate attributeName="opacity" values="0;0;0.6;0.6;0" keyTimes="0;0.17;0.2;0.96;1" dur="8s" repeatCount="indefinite"/></rect>
    <rect x="404" y="96" width="176" height="18" rx="4" fill="var(--c-green)" opacity="0"><animate attributeName="opacity" values="0;0;0.55;0.55;0" keyTimes="0;0.58;0.61;0.96;1" dur="8s" repeatCount="indefinite"/></rect><rect x="404" y="122" width="176" height="18" rx="4" fill="var(--c-green)" opacity="0"><animate attributeName="opacity" values="0;0;0.55;0.55;0" keyTimes="0;0.65;0.68;0.96;1" dur="8s" repeatCount="indefinite"/></rect><rect x="404" y="148" width="176" height="18" rx="4" fill="var(--c-green)" opacity="0"><animate attributeName="opacity" values="0;0;0.55;0.55;0" keyTimes="0;0.72;0.75;0.96;1" dur="8s" repeatCount="indefinite"/></rect><rect x="404" y="174" width="176" height="18" rx="4" fill="var(--c-green)" opacity="0"><animate attributeName="opacity" values="0;0;0.55;0.55;0" keyTimes="0;0.79;0.82;0.96;1" dur="8s" repeatCount="indefinite"/></rect>
    <text x="492" y="230" font-size="10.5" fill="var(--c-greenink)" text-anchor="middle" font-weight="700">남은 이벤트는 publisher가 발송한다
      <animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.56;0.6;0.96;1" dur="8s" repeatCount="indefinite"/>
    </text>
  </svg>
  <figcaption>같은 이벤트 네 건을 놓고 비교한 그림이다. pod이 내려가면 메모리 큐(왼쪽)에 남은 작업은 사라진다. 검토 중인 <b>outbox</b>(오른쪽)에는 커밋된 이벤트가 남아서 publisher가 발송을 다시 시도할 수 있다.</figcaption>
</figure>

오른쪽 Outbox는 이때 검토한 안이다. 아직 도입한 결과가 아니다. 왼쪽처럼 프로세스와 함께 사라지지 않게 이벤트를 남길 곳이 필요했다.

## DB에는 바뀐 상태만 남았다

배포를 빠뜨린 것이 이번 사고의 시작이었다. 세 서버의 배포를 맞추면 이번 enum 오류는 막을 수 있다. 그래도 다음에 작업이 몰리거나 pod이 종료됐을 때 이벤트를 되살릴 수 없는 구조는 남는다.

| # | 결함 | 결과 |
|---|---|---|
| 1 | 상태와 이벤트 강결합. DB commit ≠ 이벤트 발행 보장 | DB 성공, 이벤트 유실 |
| 2 | enum 하드코딩. 3개 서버가 같은 enum 직접 의존 | 신규 상태 = 동시 배포 강제 |
| 3 | 이벤트 fan-out을 단일 executor에 집중 | 6,300 태스크로 큐 용량 초과 위험 |
| 4 | 하루 1번 배치 = burst 설계 자체 | 2,100건 일괄로 이벤트 6,300건 집중 |

먼저 풀어야 할 것은 상태 변경과 이벤트 기록을 함께 남기는 일이었다. DB에는 만료 상태가 있는데, 그 상태에 따른 알림은 메모리에만 있다가 사라질 수 있었다.

Outbox를 쓰면 워크플로우 상태와 이벤트를 같은 DB 트랜잭션에 저장한다. 커밋된 이벤트는 pod이 내려가도 남고, 별도 publisher가 읽어서 발행을 시도할 수 있다.

![정합성 경계 이동](./03-consistency-boundary.svg)

검토한 테이블과 발행 흐름은 아래와 같다. publisher와 멱등성 설계는 아직 남아 있는 안이다.

```sql
CREATE TABLE workflow_outbox (
    id            BIGINT AUTO_INCREMENT PRIMARY KEY,
    workflow_code VARCHAR(50)  NOT NULL,
    event_type    VARCHAR(100) NOT NULL,
    payload       JSON         NOT NULL,
    status        VARCHAR(20)  NOT NULL DEFAULT 'PENDING',
    retry_count   INT          NOT NULL DEFAULT 0,
    created_at    DATETIME     NOT NULL DEFAULT NOW(),
    sent_at       DATETIME     NULL
);
CREATE INDEX idx_outbox_status ON workflow_outbox (status, created_at);
```

```kotlin
// 1) 트랜잭션: DB + outbox INSERT 같이
@Transactional
fun expireWorkflows(cutoff: LocalDateTime): Int {
    val transitioned = /* 기존 로직 */
    repo.saveAll(transitioned)
    outboxRepository.saveAll(transitioned.map(::toOutbox))
    return transitioned.size
    // eventPublisher.publishStatusChanged() 호출 제거. outbox로 위임.
}

// 2) 별도 publisher (스케줄러 또는 CDC)
@Scheduled(fixedDelay = 5_000)
fun publish() {
    outboxRepository.findPending(limit = 100).forEach { event ->
        runCatching { slackClient.send(event); analyticsClient.send(event) }
            .onSuccess { outboxRepository.markSent(event.id) }
            .onFailure { outboxRepository.incrementRetry(event.id) }
    }
}
```

이 안에서는 `retry_count > 3`이면 `FAILED`로 넘기고 DLQ 처리와 alert를 붙인다. 이것까지 구현했다는 뜻은 아니다.

대신 상태만 쓸 때보다 이벤트 INSERT가 더해져 DB write가 두 배가 된다. 테이블뿐 아니라 publisher와 DLQ도 운영해야 한다. 그 비용을 낼 만큼 유실이 비싼지 따져야 했다.

이번에 잃은 것에는 장애 알림이 있었다. 우리에게 장애가 났다는 사실을 알리는 작업부터 사라졌고, 실제로 알아채는 데 24분이 걸렸다. 그래서 executor 교체로 끝내기는 어려웠다.

## 다른 서버가 아직 모르는 상태라면

배포 누락 쪽도 손봤다. 새 상태를 모르는 서버가 그 값을 enum으로 변환하다 실패한 것이므로, 우선 String으로 받도록 했다.

```kotlin
data class WorkflowResponse(
    val code: String? = null,
    val workflowStatusRaw: String? = null,  // String으로 수신
) {
    val workflowStatus: WorkflowStatus?
        get() = workflowStatusRaw
            ?.let { raw -> runCatching { WorkflowStatus.valueOf(raw) }.getOrNull() }
            .also {
                if (it == null && workflowStatusRaw != null)
                    log.warn("알 수 없는 workflow 상태: {}", workflowStatusRaw)
            }
}
```

알고 있는 값이면 enum으로 바꾸고 모르는 값이면 null로 두면서 원래 값과 경고 로그, alert를 남긴다. 그 상태에서 후속 처리를 해도 되는지는 정책에 따라 판단한다.

`UNKNOWN` enum으로 묶는 안은 택하지 않았다. 새 상태가 들어왔다는 신호가 조용히 사라질까 봐서였다. 그렇다고 null과 로그만 남기면 충분한 것도 아니다. alert 임계를 잘못 잡으면 모르는 상태를 받아 놓고 아무도 알아채지 못할 수 있다.

## 하루 한 번 몰리는 일은 그대로다

Outbox를 도입해도 배치가 하루 한 번 2,100건을 바꾸는 것은 같다. 이벤트를 보관할 수 있게 될 뿐, 몰리는 작업량 자체가 줄어들지는 않는다.

만료 시점에 각각 처리하는 stream 방식도 검토했다. Kafka delay message나 개별 scheduler로 옮기는 안인데, 운영 모델까지 바꿔야 해서 P2로 미뤘다.

| # | 질문 | 현재 상태 | 목표 상태 |
|---|---|---|---|
| Q1 | 이벤트 유실 시 재처리 전략? | 없음. 거부된 태스크는 사라짐. | Outbox + retry + DLQ |
| Q2 | 이벤트 멱등성 보장? | 미설계 | Slack: at-most-once. Analytics: event_id 기반 exactly-once. |
| Q3 | 상태 변경과 이벤트 발행 정합성 경계? | DB 커밋까지만 | DB + outbox INSERT 같은 트랜잭션 |

표의 오른쪽은 목표다. Slack의 at-most-once와 Analytics의 event_id 기반 exactly-once를 어떻게 보장할지 아직 설계하지 않았다. publisher도 CDC(Debezium)로 갈지 스케줄러 폴링으로 갈지 팀 합의가 필요하다. PR이 크고 멱등성 설계도 따라와서 Outbox가 분기 안에 들어갈지는 자신이 없다.

먼저 적용한 `concurrencyLimit = 50`도 측정 결과가 아니다. 외부 rate limit 100의 절반으로 잡았다. 이 수치와 기다리는 요청의 양도 다시 볼 일이다.

회의에서 성공이라고 했던 순간으로 돌아가 보면, 확인한 건 거부 0건까지였다. 그때 프로세스를 내렸다면 기다리던 이벤트를 다시 읽을 곳은 없었다. 지금 남은 일도 바로 그 읽을 곳을 만드는 것이다.

## 참고자료

- [Spring Framework의 SimpleAsyncTaskExecutor 동시성 제한](https://docs.spring.io/spring-framework/docs/6.2.8/javadoc-api/org/springframework/core/task/SimpleAsyncTaskExecutor.html#setConcurrencyLimit(int))

---
title: "같은 버그가 두 종류 알림으로 보였습니다"
description: "두 종류의 인증 알림을 사용자 한 명의 시간순 로그에 놓으니 세션 두 벌이 서로 덮어쓰는 경로가 보였다."
date: 2026-05-02
update: 2026-11-15
tags:
- 장애분석
- 상태머신
- 외부연동
- idempotency
- dedup
- Kotlin
- enum
---

어제 저녁에는 수집 실패가 왔고, 오늘 아침에는 인증 실패가 열한 번 왔다. 에러 문구도 다르고 실패한 위치도 달랐다.

| 시점 | 알림 | 거절 위치 |
|---|---|---|
| 어제 저녁 | `errorCode: INVALID_SESSION` (수집 실패) | 비동기, 외부 데이터 소스 |
| 오늘 오전 | `[ERROR] 인증 처리 실패입니다. 다시 시도하세요` (11회) | 동기, sign API 호출 단계 |

처음에는 따로 볼 만했다. `INVALID_SESSION`은 외부 데이터 소스에서 거절한 것이고, 오늘의 5xx는 우리 sign API 호출 단계에서 났다. 각각의 로그를 열면 조사할 곳도 둘로 나뉜다.

그런데 양쪽에 같은 사용자가 있었다.

![서로 다른 서랍에 나뉘어 있던 두 종류의 알림 출력물을 라이트 테이블에 겹쳐 놓자 같은 한 줄이 정확히 맞아떨어져, 당직 개발자가 형광펜을 든 채 멈춘다.](./scene-overlaid-alert-slips.webp)

어제 수집에 실패한 사람이 오늘은 인증에 실패했다. 이 사람의 요청을 시간순으로 붙여 보기로 했다.

## 세션을 넣을 자리는 하나였다

사용자는 사전 설문을 제출하고 외부 기관 인증을 거쳐 데이터 수집과 서명(sign)을 진행한다. 현재 어디까지 왔는지는 DB의 status enum에 저장한다. 외부 인증 세션은 Redis의 `authSessionKey(workflowCode)`에 넣고 TTL을 120분으로 둔다. 후속 요청은 여기에 저장된 세션을 사용한다.

![정상 인증 흐름](./01-normal-flow.svg)

워크플로우마다 Redis 키가 하나다. 한 번 인증을 요청하고 앞으로만 진행할 때는 문제가 없다. 인증을 한 번 더 요청하면 두 번째 세션이 같은 자리에 들어가고, 첫 번째 세션은 무효가 된다.

첫 번째 세션으로 이미 진행하던 일은 남아 있다. 그 요청이 수집 단계에서 거절되면 `INVALID_SESSION`, 동기 sign 호출에서 실패하면 5xx가 됐다.

<style>
.metric-fig{--fig-surface:#ffffff;--fig-ink:#0f172a;--fig-ink2:#334155;--fig-muted:#94a3b8;--fig-hair:#e6eaf1;--fig-baseline:#d0d7e2;--c-green:#16a34a;--c-greenink:#15803d;--c-red:#ef4444;--c-redink:#b91c1c;--c-blue:#2f6fed;--c-blueink:#1d4ed8;--c-amber:#d97706;--c-amberink:#b45309;margin:2.4em 0;border:1px solid var(--fig-hair);border-radius:18px;background:var(--fig-surface);padding:18px 20px 10px;overflow:hidden;box-shadow:0 1px 2px rgba(2,6,23,.05),0 14px 40px rgba(2,6,23,.09)}
.metric-fig svg{width:100%;height:auto;display:block;max-width:100%}
.metric-fig svg text{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace}
.metric-fig figcaption{font-size:13.5px;color:var(--fig-muted);line-height:1.6;padding:12px 2px 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.metric-fig figcaption b{color:var(--fig-ink2);font-weight:600}
@media (prefers-reduced-motion: reduce){.metric-fig svg animate,.metric-fig svg animateMotion{display:none}}
</style>

<figure class="metric-fig">
  <svg viewBox="0 0 660 214" role="img" aria-label="세션 2가 세션 1을 덮어쓰고, 세션 1로 진행 중이던 요청이 외부 관문에서 INVALID_SESSION으로 거절된다" xmlns="http://www.w3.org/2000/svg">
    <text x="70" y="76" font-size="11" fill="var(--fig-muted)">인증 트리거 1회차</text>
    <text x="70" y="118" font-size="11" fill="var(--fig-muted)">인증 트리거 2회차</text>
    <line x1="196" y1="72" x2="248" y2="76" stroke="var(--fig-baseline)"/>
    <line x1="196" y1="114" x2="248" y2="112" stroke="var(--fig-baseline)"/>
    <rect x="252" y="50" width="150" height="88" rx="10" fill="none" stroke="var(--fig-baseline)"/>
    <text x="327" y="40" font-size="11" fill="var(--fig-muted)" text-anchor="middle">Redis 세션 키 하나</text>
    <rect x="268" y="62" width="118" height="26" rx="6" fill="var(--c-green)">
      <animate attributeName="opacity" values="0;0;0.9;0.9;0.18;0.18;0" keyTimes="0;0.04;0.08;0.30;0.34;0.97;1" dur="8s" repeatCount="indefinite"/>
    </rect>
    <text x="327" y="79" font-size="11" fill="#ffffff" text-anchor="middle" font-weight="700">세션 1
      <animate attributeName="opacity" values="0;0;1;1;0.35;0.35;0" keyTimes="0;0.04;0.08;0.30;0.34;0.97;1" dur="8s" repeatCount="indefinite"/>
    </text>
    <line x1="268" y1="75" x2="386" y2="75" stroke="var(--c-red)" stroke-width="2">
      <animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.32;0.36;0.97;1" dur="8s" repeatCount="indefinite"/>
    </line>
    <rect x="268" y="100" width="118" height="26" rx="6" fill="var(--c-amber)">
      <animate attributeName="opacity" values="0;0;0.95;0.95;0" keyTimes="0;0.28;0.32;0.97;1" dur="8s" repeatCount="indefinite"/>
    </rect>
    <text x="327" y="117" font-size="11" fill="#ffffff" text-anchor="middle" font-weight="700">세션 2
      <animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.28;0.32;0.97;1" dur="8s" repeatCount="indefinite"/>
    </text>
    <rect x="520" y="50" width="116" height="88" rx="10" fill="none" stroke="var(--fig-baseline)"/>
    <text x="578" y="98" font-size="12" fill="var(--fig-ink)" text-anchor="middle" font-weight="700">외부 관문</text>
    <line x1="406" y1="160" x2="516" y2="160" stroke="var(--fig-baseline)" stroke-dasharray="3 4"/>
    <text x="300" y="164" font-size="10.5" fill="var(--fig-muted)">세션 1로 진행 중이던 작업</text>
    <circle r="6" fill="var(--c-green)">
      <animateMotion path="M410 160 L512 160" keyPoints="0;0;1;1" keyTimes="0;0.44;0.58;1" calcMode="linear" dur="8s" repeatCount="indefinite"/>
      <animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.43;0.46;0.58;0.62;1" dur="8s" repeatCount="indefinite"/>
    </circle>
    <g stroke="var(--c-red)" stroke-width="3" stroke-linecap="round">
      <line x1="560" y1="152" x2="596" y2="182"/>
      <line x1="596" y1="152" x2="560" y2="182"/>
      <animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.58;0.62;0.94;1" dur="8s" repeatCount="indefinite"/>
    </g>
    <text x="578" y="204" font-size="10.5" fill="var(--c-redink)" text-anchor="middle" font-weight="700">INVALID_SESSION
      <animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.58;0.62;0.94;1" dur="8s" repeatCount="indefinite"/>
    </text>
  </svg>
  <figcaption>한 워크플로우에 두 세션이 생성됐다. <b>세션 2</b>가 발급되면 <b>세션 1</b>은 무효가 되고, 이전 세션을 사용하는 후속 요청이 거절된다.</figcaption>
</figure>

이제 두 알림이 같은 사용자에게 온 이유는 설명됐다. 아직 설명하지 못한 건 세션을 두 번 만든 이유였다. 중복 요청을 막는 코드가 분명 있었는데.

## 가드는 있었고, 상태 하나가 없었다

인증 요청 앞에는 이런 조건이 있었다. 이걸 보고 중복 요청은 막고 있다고 생각해서 의심이 늦었다.

```kotlin
// AuthRequestService.kt
if (workflow.primaryAuth?.isAuthInProgress() == true) {
    return AuthResponse(result = true, skipped = true)
}
```

`isAuthInProgress()`가 무엇을 진행 중으로 보는지 내려가 봤다.

```kotlin
private val AUTH_IN_PROGRESS_STATUSES =
    setOf(COLLECTION_REQUESTED, COLLECTING, COLLECTED)
//        ▲ AUTH_REQUESTED 가 없음
```

인증요청을 막 보낸 상태인 `AUTH_REQUESTED`가 없었다. 수집에 들어간 뒤부터 진행 중으로 보는 셈이다. 첫 요청 직후 한 번 더 누르면 이 조건을 통과하고, 외부 인증을 다시 호출해 세션을 덮어썼다.

상태 하나 넣으면 끝이겠네. 처음에는 여기까지 생각했다.

그런데 인증요청을 연달아 두 번 누른 것으로 설명되지 않는 사용자도 있었다. 그 사람의 로그에는 두 인증요청 사이에 사전 설문 저장이 끼어 있었다.

| 시각 | 행동 | DB | Redis |
|---|---|---|---|
| T+0 | 사전 설문 1 | `PRE_POLL_DONE` | (없음) |
| T+45s | 인증요청 1 | `AUTH_REQUESTED` | 세션 1 |
| T+1m30s | 사전 설문 2 (답변 수정) | `PRE_POLL_DONE` 으로 reset | 세션 1 그대로 |
| T+1m55s | 인증요청 2 | `AUTH_REQUESTED` | **세션 2가 1을 덮어씀** |

두 번째 설문을 저장한 시점에 DB만 `PRE_POLL_DONE`으로 돌아갔다. Redis에는 첫 번째 인증 세션이 그대로 남아 있었다. 설문 저장 코드는 이미 존재하는 워크플로우에도 아래 두 줄을 실행했다.

```kotlin
// 이미 존재하는 워크플로우에도 상태를 덮어쓰기
fromDb.workflowStatus = WorkflowStatus.PRE_POLL_DONE
fromDb.primaryAuth = WorkflowAuthStatus.PRE_POLL_DONE   // 인증 진행 중이어도 reset
```

인증이 진행 중이었어도 답변을 다시 저장하면 인증 전 상태로 돌아간다. 뒤이어 인증요청이 들어왔을 때는 `AUTH_REQUESTED`를 목록에 넣어 둬도 소용이 없다. DB에 그 상태가 남아 있지 않으니까.

하나는 인증요청 직후의 상태를 빠뜨린 문제였고, 다른 하나는 설문 저장이 상태를 되돌리는 문제였다. 버튼 뒤의 가드만 보고 끝냈으면 두 번째 경로는 그대로 뒀을 것이다.

## 답변은 저장하되 인증을 되돌리지 않기로 했다

인증 요청 쪽은 진행 중 목록에 `AUTH_REQUESTED`를 추가했다. 설문 저장 쪽은 주 인증이나 부수 인증 중 하나라도 진행 중이면 상태를 초기화하지 않도록 바꿨다. 답변 필드는 그대로 갱신한다.

```kotlin
val authInProgress = (fromDb.primaryAuth?.isAuthInProgress() == true) ||
                     (fromDb.secondaryAuth?.isAuthInProgress() == true)

if (!authInProgress) {
    fromDb.workflowStatus = WorkflowStatus.PRE_POLL_DONE
    fromDb.primaryAuth = WorkflowAuthStatus.PRE_POLL_DONE
}
// 답변 필드는 status와 무관하게 항상 갱신
fromDb.answerField1 = ...
```

여기서 걸리는 경우가 하나 있다. 인증 중에 사용자가 정말 답을 바꿨고, 그 답이 부수 채널 인증의 필요 여부를 결정한다면? 답변은 새 값인데 인증 분기는 이전 판단에 머물 수 있다.

운영 데이터에서 인증 중 재제출은 대부분 화면 재호출이었다. 그래서 일단 상태를 보존하는 쪽을 택했지만 모든 경우를 검증하지는 못했다. 답변 변경에 따라 인증을 다시 계산해야 하는 범위는 남은 문제다.

이미 세션이 무효가 된 사용자에게는 이 수정만으로 충분하지 않았다. 수집 재시도 정책도 봐야 했다.

```kotlin
val COLLECT_RETRY_EXCLUDE_ERROR = listOf("SERVICE_UNAVAILABLE", "INVALID_SESSION")
fun needRetry(errorCode: String?): Boolean = !COLLECT_RETRY_EXCLUDE_ERROR.contains(errorCode)
```

`INVALID_SESSION`은 자동 재시도 대상에서 빠져 있었다. 무효인 세션으로 같은 요청을 보내 봐야 성공할 수 없으니, 반복 호출을 막는 데는 맞는 정책이었다. 대신 사용자가 다시 진행하려면 운영자가 수동으로 초기화하거나 외부 세션 TTL 120분이 지나기를 기다려야 했다. 잘못 발급한 세션을 복구하는 일은 별도로 남았다.

## 다음 상태를 추가할 사람은 이 목록을 기억할까

핫픽스로 고친 목록은 이렇게 됐다.

```kotlin
private val AUTH_IN_PROGRESS_STATUSES =
    setOf(AUTH_REQUESTED, COLLECTION_REQUESTED, COLLECTING, COLLECTED)
```

변경은 작았다. 그래도 다음에 상태가 하나 늘면 같은 누락이 생길 수 있었다. set에 넣지 않은 값은 그냥 false가 된다. 컴파일러가 빠뜨렸다고 알려주지도 않는다.

그래서 장기적으로는 새 상태의 진행 여부를 빠뜨리면 컴파일이 안 되는 exhaustive `when`을 생각했다.

```kotlin
fun isAuthInProgress(): Boolean = when (this) {
    AUTH_REQUESTED, COLLECTION_REQUESTED, COLLECTING, COLLECTED -> true
    PRE_POLL_DONE, NOT_NEEDED, COLLECT_FAIL -> false
    // 새 status 추가 시 컴파일 에러로 강제됨
}
```

새 status를 추가하고 분기를 쓰지 않으면 컴파일 오류가 난다. 목록을 같이 고치라고 기억해 두는 것보다는 놓치기 어렵다. 이 전환은 핫픽스 다음에 할 일로 남겼다.

사용자 한 명의 시간순 트레이스를 그리는 데 30분이 걸렸다. 그 줄을 따라가면서 인증 버튼만 보던 눈이 설문 저장 코드까지 갔다. 처음 알림 두 종류를 따로 조사했을 때는 보이지 않았던 경로였다.

이제 두 군데를 고쳤으니 알림도 줄어야 했다. 그런데 핫픽스를 머지하고도 카운트가 0이 되지 않았다. 그 뒤에 다시 확인한 것은 [다음 편](../why3/)에 적었다.

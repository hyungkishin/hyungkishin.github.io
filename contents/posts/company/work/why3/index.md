---
title: "오류 안내에 따른 재시도로 실패 알림이 반복된 이유"
description: "인증 버그를 고친 뒤에도 같은 사용자의 실패 알림이 반복됐다. 화면의 재시도 안내와 이미 실패한 세션을 함께 확인했다."
date: 2026-05-02
update: 2026-11-15
tags:
- 장애분석
- 자가증식
- UX
- workflow
---

[앞 편](../why2/)에서 인증 세션이 두 번 만들어지는 경로를 두 군데 고쳤다. 배포까지 했으니 같은 알림은 잠잠해질 줄 알았다.

오전 9시 56분에 네 건. 10시 34분에 또 한 건. 11시 8분에는 세 건이 더 왔다.

```text
09:56 → 4건
10:34 → 1건
11:08 → 3건
12:45 → 2건
13:51 → 4건
```

서버 셋 중 어디에 예전 코드가 남았나 싶었다. rolling update 상태를 확인했지만 세 대 모두 새 버전이었다.

![서버 세 대의 배포가 모두 초록색으로 끝난 걸 보고 커피를 들던 운영자 옆에서, 휴대폰에 11시 8분 알림이 다시 켜져 커피잔이 입 앞에서 멈춘다.](./scene-green-deploy-alert-again.webp)

세션을 덮어쓰는 코드가 더 있는지도 찾았다. 확인한 범위에서는 다른 경로가 나오지 않았다. 배포는 됐고 두 입구도 막았는데, 이 알림들은 어디서 오는 걸까.

## 새로 실패한 사람인 줄 알았다

시간순으로 들어오는 알림만 보면 여기저기서 실패가 더 생기는 것처럼 보였다. 로그를 사용자별로 묶으니 같은 사람이 여러 번 나왔다.

```text
사용자 X: 09:56, 10:34, 11:08  (3건)
사용자 Y: 12:45, 13:51         (2건)
```

X는 9시 56분에도, 10시 34분에도, 11시 8분에도 실패했다. 재시도할 때 화면에서 무슨 안내를 받았는지 봤다.

```kotlin
class ExternalAuthClientException(
    message: String = "인증 처리 실패입니다. 다시 시도하세요"
) : ...
```

다시 시도하라고 써 있었다. 사용자는 그 말대로 인증요청을 다시 누르거나 사전 설문을 다시 제출했다. 앞 편에서 봤던 두 경로로 돌아오는 행동이었다.

| 사용자 행동 | 재현되는 입구 | 결과 |
|---|---|---|
| 인증요청 다시 클릭 | 입구 A | 기존 실패 상태에서 요청 반복 |
| 사전 설문 다시 제출 | 입구 B | 기존 실패 상태의 복구 여부 확인 필요 |

다만 같은 행동이 나왔다고 세션 덮어쓰기가 또 일어났다고 볼 수는 없었다. 새 세션을 중복 발급하는 일은 막았지만, 배포 전에 이미 무효가 된 세션까지 살아나는 것은 아니었다. 그 상태에서 요청을 반복하면 또 실패할 수 있다.

나는 새로 실패한 요청을 찾고 있었는데, 사용자에게는 아직 끝나지 않은 실패였다.

<style>
.metric-fig{--fig-surface:#ffffff;--fig-ink:#0f172a;--fig-ink2:#334155;--fig-muted:#94a3b8;--fig-hair:#e6eaf1;--fig-baseline:#d0d7e2;--c-green:#16a34a;--c-greenink:#15803d;--c-red:#ef4444;--c-redink:#b91c1c;--c-blue:#2f6fed;--c-blueink:#1d4ed8;--c-amber:#d97706;--c-amberink:#b45309;margin:2.4em 0;border:1px solid var(--fig-hair);border-radius:18px;background:var(--fig-surface);padding:18px 20px 10px;overflow:hidden;box-shadow:0 1px 2px rgba(2,6,23,.05),0 14px 40px rgba(2,6,23,.09)}
.metric-fig svg{width:100%;height:auto;display:block;max-width:100%}
.metric-fig svg text{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace}
.metric-fig figcaption{font-size:13.5px;color:var(--fig-muted);line-height:1.6;padding:12px 2px 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.metric-fig figcaption b{color:var(--fig-ink2);font-weight:600}
@media (prefers-reduced-motion: reduce){.metric-fig svg animate,.metric-fig svg animateMotion{display:none}}
</style>

<figure class="metric-fig">
  <svg viewBox="0 0 660 234" role="img" aria-label="실패 화면의 다시 시도하세요 문장을 사용자가 따라 하면 결함이 다시 트리거되는 루프가 끝없이 돈다" xmlns="http://www.w3.org/2000/svg">
    <path d="M330 44 H520 Q556 44 556 80 V152 Q556 188 520 188 H140 Q104 188 104 152 V80 Q104 44 140 44 Z" fill="none" stroke="var(--fig-baseline)" stroke-dasharray="4 5"/>
    <circle r="6" fill="var(--c-red)">
      <animateMotion dur="6s" repeatCount="indefinite" path="M330 44 H520 Q556 44 556 80 V152 Q556 188 520 188 H140 Q104 188 104 152 V80 Q104 44 140 44 Z"/>
    </circle>
    <rect x="252" y="30" width="156" height="26" rx="7" fill="var(--c-red)" opacity="0.14"/>
    <text x="330" y="47" font-size="11" fill="var(--c-redink)" text-anchor="middle" font-weight="700">세션 덮어쓰기, 실패</text>
    <rect x="474" y="103" width="164" height="26" rx="7" fill="var(--c-amber)" opacity="0.16"/>
    <text x="556" y="120" font-size="11" fill="var(--c-amberink)" text-anchor="middle" font-weight="700">"다시 시도하세요"</text>
    <rect x="238" y="175" width="184" height="26" rx="7" fill="var(--c-blue)" opacity="0.14"/>
    <text x="330" y="192" font-size="11" fill="var(--c-blueink)" text-anchor="middle" font-weight="700">사용자, 시키는 대로 재시도</text>
    <rect x="30" y="103" width="148" height="26" rx="7" fill="var(--fig-baseline)" opacity="0.4"/>
    <text x="104" y="120" font-size="11" fill="var(--fig-ink2)" text-anchor="middle" font-weight="700">인증 재트리거</text>
    <text x="330" y="110" font-size="11" fill="var(--fig-muted)" text-anchor="middle">코드 픽스를 머지해도</text>
    <text x="330" y="128" font-size="11" fill="var(--fig-muted)" text-anchor="middle">이 원은 계속 돈다</text>
    <text x="330" y="152" font-size="13" fill="var(--c-redink)" text-anchor="middle" font-weight="800">운영 알림 +1
      <animate attributeName="opacity" values="0;1;0;0" keyTimes="0;0.05;0.2;1" dur="6s" repeatCount="indefinite"/>
    </text>
  </svg>
  <figcaption>실패 상태에서 재시도 안내에 따라 같은 요청을 반복하면 실패 알림이 추가된다. 알림은 한 바퀴에 <b>+1</b>씩 쌓인다.</figcaption>
</figure>

그림에서 세션 덮어쓰기는 이 사용자의 실패가 시작된 지점이다. 배포 뒤 알림이 한 번 더 왔다고 그때마다 새 덮어쓰기가 있었다는 뜻은 아니다. 이미 실패한 상태에서 재시도 안내를 따라 돌아온 요청을 구분해야 했다.

## 바로 보이는 실패와 나중에 보이는 실패

사용자가 언제 다시 누를 수 있는지도 실패한 위치에 따라 달랐다.

![두 알림 분기 + 반복 발생 루프](./05-alert-divergence.svg)

| 분기 | 거절 시점 | 사용자 노출 | 운영자 알림 |
|---|---|---|---|
| 동기 5xx | sign API 호출 단계 | "인증 처리 실패입니다. 다시 시도하세요" | `[ERROR] 인증 처리 실패입니다…` |
| 비동기 거절 | sign 통과 후 수집 단계 | 즉시 안 보임. 수집 결과 후 안내 | `errorCode: INVALID_SESSION` |

sign API에서 동기로 실패하면 사용자는 그 자리에서 오류를 본다. 그리고 그 자리에서 다시 누를 수 있다. 비동기 수집 중 거절된 경우에는 결과 안내가 뒤늦게 온다.

오류를 빨리 보여주는 건 필요한 일이다. 그런데 우리 화면은 빠르게 실패를 보여주고, 성공할 수 없는 재시도를 권하고 있었다. 안내 문장까지 살펴야 했던 이유다.

## 30초라는 기준도 아직은 감이었다

같은 워크플로우에서 짧은 시간 안에 재시도하면 메시지를 나눠 보내도록 했다.

```kotlin
when {
    isRecentRetry(workflowCode, withinSeconds = 30) -> {
        "잠시 후 다시 시도해 주세요. 이전 인증이 처리 중입니다."
    }
    else -> {
        "인증 처리 실패입니다. 다시 시도하세요."
    }
}
```

코드는 30초 안의 재시도에 이전 인증이 처리 중이라는 안내를 돌려준다. 문구를 나눴을 뿐, 이 분기로 무효 세션을 복구할 수는 없다.

| 조치 | 막는 자리 |
|---|---|
| 입구 차단 (앞 편의 A, B) | 결함의 발현 (코드) |
| 외부 idempotency 계약 | 결함이 나도 외부에서 흡수 |
| 메시지 분기 | 결함의 증폭 (사용자 행동) |

앞 편의 코드 수정은 중복 인증이 생기는 입구를 막는 일이다. 외부 idempotency 계약은 중복이 들어가더라도 외부에서 흡수하게 하는 문제이고, 메시지 분기는 불필요한 반복 요청을 줄이는 보조 조치다. 안내만 고쳐서는 최초의 결함을 막을 수 없다.

`isRecentRetry`의 30초도 측정해서 정한 값은 아니다. 너무 짧으면 재시도를 놓치고, 너무 길면 정말 다시 시도해야 하는 사람에게 기다리라고 할 수 있다. 앞에서 본 X의 첫 두 알림은 38분 차이였다. 적어도 저 두 시각은 30초 안에 들어오지 않는다.

그 사이 사용자가 실제로 언제 버튼을 눌렀는지까지 봐야 이 조건이 무엇을 잡는지 알 수 있다. 알림 시각만 가지고 메시지 분기가 효과를 냈다고 말할 수는 없었다.

결국 이미 무효가 된 세션에는 별도의 복구가 필요했다. `INVALID_SESSION`은 자동 재시도에서도 제외돼 있다. 외부 세션 TTL 120분이 지나 새 세션을 발급받거나, 그 전에 운영자가 수동으로 초기화해야 했다.

9시 56분과 10시 34분의 알림을 처음 봤을 때 나는 배포 상태부터 열었다. 같은 사용자의 요청이라는 걸 알고 나서야 그 사람이 보던 화면을 열었다. 코드는 고쳐져 있었지만 화면에는 여전히 다시 시도하라고 쓰여 있었다.

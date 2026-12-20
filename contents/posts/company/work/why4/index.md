---
title: "8시간 내 단일 실행을 전제로 한 배치에서 반복 누락이 발생한 이유"
description: "새벽 배치의 병렬도를 바꿔도 같은 사용자가 누락됐다. 다음 실행에서 처리 대상을 고르는 조건을 살폈다."
date: 2026-05-02
update: 2026-11-15
tags:
- 배치
- SLA
- 멱등성
- 외부의존성
- timeout
- SpringBatch
- Kotlin
---

새벽 배치가 여덟 시간 안에 끝나지 않았다. 동시에 처리하는 사용자 수가 부족한가 싶어 30을 50으로 올렸다. 이번에는 외부 API에서 429가 쌓였다. 다시 30으로 내렸다.

한동안은 시간 안에 들어왔다. 다음 달에 대상이 늘자 또 넘겼다. 이틀 동안 이 숫자를 만지는 사이, 운영에서는 같은 사용자가 며칠째 빠지고 있다고 했다.

## 4.6시간이라고 계산해 놓고

매일 0시부터 8시까지 사용자 50만 명의 외부 데이터를 적재하는 배치였다. 사용자마다 1년치 데이터를 조회해 저장하고, 적재한 데이터로 다음 날 새벽 알림을 보낸다. 외부 호출 timeout은 3초였다. 실패하면 예외를 잡고 건너뛰었다.

동시 처리 수를 올리면 rate limit에 걸리고 내리면 오래 걸렸다. timeout을 늘리자니 한 건을 더 오래 기다려야 하니 전체 시간도 늘 것 같았다. 그때 머릿속에서 하던 계산이 이거였다.

```text
1.1만 건 × 건당 1.5초 ≈ 4.6시간
```

이 숫자를 보고 처리량이 부족하다고 생각했다. 그런데 4.6시간은 1.1만 건을 한 건씩 처리했을 때 시간을 더한 값이다. 동시 처리 수 30이 계산에서 빠져 있었다.

```text
11,000 × 1.5초 ÷ 30 = 550초 ≈ 9.17분
500,000 × 1.5초 ÷ 30 = 25,000초 ≈ 6.94시간
```

30개가 계속 병렬로 돈다고 가정하면 1.1만 건은 약 9.17분이다. 전체 50만 명으로 계산하면 약 6.94시간이고. 둘 다 실제 경과 시간이 아니라 이론값이다. 실제 배치에는 429와 대기, 재시도도 섞여 있었다.

식에 쓴 1.1만 건이 50만 명 중 어떤 범위인지도 분명하지 않았다. 저 곱셈만으로 하룻밤에 처리할 수 있는 양을 설명할 수는 없었다. 더구나 누가 빠지는지는 아예 들어 있지도 않았다.

![같은 사용자가 며칠째 누락됐다는 제보를 그림으로 옮겼다. 처리량 다이얼 옆에는 각 날의 같은 줄만 빈 출석표 세 장이 놓여 있다.](./scene-same-row-blank.webp)

같은 사용자가 며칠째 빠진다면 순서가 밀린 건지, 그 사람만 매번 실패하는 건지부터 봐야 했다. 동시 처리 수를 만지느라 그 확인을 이틀 뒤로 미뤘다. 이 사건에서 제일 부끄러운 대목이다.

## 매일 같은 3초에 걸렸다

누락된 사용자 한 명이 어떤 코드를 거치는지 따라갔다.

![As-Is, 빨간 박스 3개](./01-as-is-call-graph.svg)

| # | 코드 위치 | 결함 |
|---|---|---|
| 1 | `Tasklet.execute:120` | 1년 범위 raw 풀스캔 호출 |
| 2 | `ExternalDataProvider.kt:27` | 일반 API용 `withTimeout(3000)` 가드 |
| 3 | `Tasklet.execute:228` | `catch (Exception)` 으로 timeout silent skip |

1년치 raw 데이터를 전부 읽는데, 호출에는 일반 API용 `withTimeout(3000)`이 붙어 있었다. 데이터가 많은 사용자는 이 3초를 넘길 수 있었다. 그러면 `catch (Exception)`에서 기록 없이 건너뛰고, 다음 날 같은 범위와 같은 제한으로 또 조회했다.

동시 처리 수를 50으로 바꿔도 그 사람의 조회 제한은 여전히 3초다. 왜 빠졌는지 남기지 않으니 다음 실행도 달라질 것이 없었다.

그런데 꼭 새벽 한 번의 실행에서 전부 끝내야 하나?

운영 일정을 다시 보니 발송은 적재 다음 날 새벽이었다. 8시간짜리 실행 한 번을 끝내는 것과, 발송 전에 24시간 안에 적재를 마치는 것은 다른 조건이었다. 데이터도 전년도분이라 한 번 적재한 값을 다시 가져올 필요가 없었다.

그렇다면 성공한 사람은 빼고, 남은 사람에게 시간을 더 쓸 수 있었다. 재실행할 때 처음부터 전부 조회하는 부분부터 바꾸기로 했다.

## 다음 실행에는 남은 사람만

![To-Be, 멱등 필터 + batch 전용 호출 + 분리 catch](./02-to-be-call-graph.svg)

```kotlin
fun execute(): RepeatStatus {
    val candidateIds = candidateReader.findActiveUserIds(targetYear)
    val processed   = materialRepo.findAllProcessedIds(targetYear)
    val pendingIds  = candidateIds - processed   // 멱등 필터

    log.info("targetYear={} candidates={} processed={} pending={}",
        targetYear, candidateIds.size, processed.size, pendingIds.size)

    pendingIds.chunked(CHUNK_SIZE).forEach { chunk ->
        chunk.forEach(::processOne)
    }
    return RepeatStatus.FINISHED
}
```

후보 ID에서 해당 연도의 처리 완료 ID를 뺀다. `candidateIds - processed`를 다음 실행의 대상으로 삼으면 중간에 pod이 내려가도 성공한 사람까지 다시 처리하지 않는다.

<style>
.metric-fig{--fig-surface:#ffffff;--fig-ink:#0f172a;--fig-ink2:#334155;--fig-muted:#94a3b8;--fig-hair:#e6eaf1;--fig-baseline:#d0d7e2;--c-green:#16a34a;--c-greenink:#15803d;--c-red:#ef4444;--c-redink:#b91c1c;--c-blue:#2f6fed;--c-blueink:#1d4ed8;--c-amber:#d97706;--c-amberink:#b45309;margin:2.4em 0;border:1px solid var(--fig-hair);border-radius:18px;background:var(--fig-surface);padding:18px 20px 10px;overflow:hidden;box-shadow:0 1px 2px rgba(2,6,23,.05),0 14px 40px rgba(2,6,23,.09)}
.metric-fig svg{width:100%;height:auto;display:block;max-width:100%}
.metric-fig svg text{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace}
.metric-fig figcaption{font-size:13.5px;color:var(--fig-muted);line-height:1.6;padding:12px 2px 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.metric-fig figcaption b{color:var(--fig-ink2);font-weight:600}
@media (prefers-reduced-motion: reduce){.metric-fig svg animate,.metric-fig svg animateMotion{display:none}}
</style>

<figure class="metric-fig">
  <svg viewBox="0 0 660 250" role="img" aria-label="위 레인은 매일 전원을 처음부터 다시 처리하며 같은 자리에서 실패하고 아래 레인은 출석부 덕분에 남은 사람만 처리한다" xmlns="http://www.w3.org/2000/svg">
    <text x="24" y="30" font-size="12" fill="var(--fig-muted)" font-weight="600">Before: 매일 전원 다시</text>
    <circle cx="60" cy="70" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="60" cy="70" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.05;0.08;0.70;0.74;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="112" cy="70" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="112" cy="70" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.095;0.125;0.70;0.74;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="164" cy="70" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="164" cy="70" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.14;0.17;0.70;0.74;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="216" cy="70" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="216" cy="70" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.185;0.215;0.70;0.74;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="268" cy="70" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="268" cy="70" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.22999999999999998;0.26;0.70;0.74;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="320" cy="70" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="320" cy="70" r="11" fill="var(--c-red)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.27499999999999997;0.305;0.70;0.74;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="372" cy="70" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="372" cy="70" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.32;0.35;0.70;0.74;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="424" cy="70" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="424" cy="70" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.365;0.395;0.70;0.74;1" dur="9s" repeatCount="indefinite"/></circle>
    <text x="510" y="74" font-size="11" fill="var(--c-redink)" font-weight="700">다음날: 전원 리셋
      <animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.70;0.74;0.9;1" dur="9s" repeatCount="indefinite"/>
    </text>
    <text x="24" y="140" font-size="12" fill="var(--fig-muted)" font-weight="600">After: 출석부, 남은 사람만</text>
    <circle cx="60" cy="180" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="60" cy="180" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.05;0.08;0.96;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="112" cy="180" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="112" cy="180" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.095;0.125;0.96;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="164" cy="180" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="164" cy="180" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.14;0.17;0.96;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="216" cy="180" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="216" cy="180" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.185;0.215;0.96;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="268" cy="180" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="268" cy="180" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.22999999999999998;0.26;0.96;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="320" cy="180" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="320" cy="180" r="11" fill="var(--c-red)"><animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;0.27499999999999997;0.305;0.74;0.78;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="320" cy="180" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.80;0.84;0.96;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="372" cy="180" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="372" cy="180" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.32;0.35;0.96;1" dur="9s" repeatCount="indefinite"/></circle><circle cx="424" cy="180" r="11" fill="var(--fig-baseline)" opacity="0.45"/><circle cx="424" cy="180" r="11" fill="var(--c-green)"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.365;0.395;0.96;1" dur="9s" repeatCount="indefinite"/></circle>
    <text x="510" y="184" font-size="11" fill="var(--c-greenink)" font-weight="700">다음날: 6번만
      <animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;0.74;0.78;0.96;1" dur="9s" repeatCount="indefinite"/>
    </text>
    <text x="24" y="236" font-size="10.5" fill="var(--fig-muted)">빨간 점: 데이터가 많아 3초 벽에 걸리는 사용자. Before에서는 매일 같은 자리에서 실패한다.</text>
  </svg>
  <figcaption>멱등 필터(<b>candidateIds - processed</b>)를 적용하면 위처럼 전체를 다시 실행하지 않고 아래처럼 미처리 대상만 재처리한다.</figcaption>
</figure>

| 시나리오 | Before | After |
|---|---|---|
| Pod 종료 (1만 중 8천 처리 후) | 1만 처음부터 다시 | 남은 2천만 추가 처리 |
| 외부 API 일시 장애 | 매일 같은 사용자 timeout | 다음날 미처리 분량만 자동 재처리 |
| 모수 폭증 | 8h 초과로 cron 겹침 | 7h timebox 후 다음날 이어서 |

추가되는 것은 조회 쿼리 한 번과 ID Set 메모리 약 4MB, 인덱스 하나였다.

```sql
CREATE INDEX idx_material_processed ON campaign_material (target_year, processed_at);
```

코드보다 합의가 필요했던 건 운영 일정이었다. 새벽 배치 한 번이면 다 끝난다고 보고 있던 것을, 적재 후 익일 새벽에 발송하는 규칙에 맞춰 다시 이야기했다. 발송과 적재가 같은 날이어야 하는 서비스라면 이 시간을 확보할 수 없다.

재실행할 수 있게 됐다고 같은 3초 timeout을 그대로 두면 또 같은 사람이 빠진다. 그 제한도 따로 봐야 했다.

## 화면에서 기다리는 3초를 배치가 가져다 썼다

`getStat()`은 원래 사용자가 화면을 보며 기다리는 API에서 쓰던 함수였다. 배치가 같은 함수를 호출하면서 3초 제한까지 가져왔다. 호출하는 목적이 달라졌는데 시간 제한은 그대로였던 것이다.

일반 API는 유지하고 배치용 호출을 분리했다.

```kotlin
class ExternalDataProvider(private val client: ExternalClient) {
    // 일반 API: 사용자 화면 보고 있어서 3초 안에 응답해야 함
    suspend fun getStat(userId: Long, range: DateRange): List<Record> =
        withTimeout(3_000) { client.fetch(userId, range) }

    // batch: timeout 가드 없음 (OkHttp 기본 ~10s 까지 대기)
    suspend fun getStatForBatch(userId: Long, range: DateRange): List<Record> =
        client.fetch(userId, range)
}
```

배치에서는 바깥의 3초 가드를 빼고 클라이언트의 대기 설정을 따르게 했다. 첫 적재 시간이 10~30% 늘 수 있다는 부담은 받아들이기로 했다. 이 범위는 코드를 바꾼 뒤 잰 값은 아니다. 이번에는 오래 걸리는 사용자를 빠뜨리지 않는 쪽을 택했고, 대상이 100만 명을 넘으면 처리 시간을 다시 재야 한다.

실패도 구분해서 남겼다. timeout이면 다음 조회를 기다릴 수 있지만 데이터 자체의 오류라면 재시도만 해서는 낫지 않는다.

```kotlin
chunk.forEach { userId ->
    try {
        processOne(userId)
    } catch (e: TimeoutException) {
        timeoutQueue.add(userId)
        externalApiTimeoutCounter.increment()
        log.warn("timeout userId={}, will be retried tomorrow", userId)
    } catch (e: Exception) {
        skipException.put(userId, e)
        log.error("skip userId={} cause={}", userId, e.javaClass.simpleName)
    }
}
```

timeout 대상은 따로 모으고 카운터와 경고 로그를 남긴다. 그 밖의 예외는 사용자 ID와 원인을 기록한다. 운영에서 외부 API의 상태를 볼 수 있도록 timeout 비율이 5%를 넘을 때 알림도 나누었다.

```promql
sum(rate(external_api_timeout_total[5m]))
/
sum(rate(batch_processed_total[5m])) > 0.05
```

## 다시 돌릴 수는 있게 됐다

![장애 유형별 미처리 대상과 재실행 경로](./03-failure-scenarios-sla.svg)

처리 완료 필터에 7시간 타임박스와 자동 재실행 cron을 붙여 남은 분량을 이어받게 했다. 그렇다고 24시간 SLA를 보장한 것은 아니다. 외부 장애가 얼마나 길어지는지, 미처리 대상이 얼마나 남는지에 따라 기한을 넘길 수 있다. 그 시간과 처리량은 계속 확인해야 한다.

분기 회의에서는 아직도 왜 한 번에 다 못 하느냐는 질문이 나온다. 닫힌 연도의 stat 테이블을 직접 읽는 안도 있지만 호환성을 확인하지 못해 미뤘다. OkHttp의 connect/read timeout을 명시하는 일과 모수 정의도 아직 합의하지 못했다.

처음 이틀 동안은 30을 50으로 올렸다 내렸다 했다. 그때 바로 봤어야 할 건 며칠째 빠지는 사용자의 조회와, 발송이 익일 새벽이라고 적힌 일정표였다. 그 둘을 보고 나서야 다음 실행에서 무엇을 다시 해야 할지 정할 수 있었다.

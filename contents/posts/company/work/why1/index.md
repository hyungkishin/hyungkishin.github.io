---
title: "캐시 hit률 100%인데 왜 응답이 느렸을까"
description: "캐시 적중률이 99.9%여도 Redis 왕복은 남는다. 1년에 한 번 바뀌는 데이터를 앱 메모리에 1분 동안 두기로 했다."
date: 2026-05-02
update: 2026-11-15
tags:
- 캐시
- 2-tier
- Caffeine
- Redis
- PubSub
- Spring
- Kotlin
---

그라파나에 찍힌 캐시 적중률은 99.9%였다. 이 정도면 캐시는 제 할 일을 하고 있는 것 같은데, Redis에서 값을 찾은 요청도 4~6ms씩 걸렸다.

키 하나 읽는 데 이 시간이 다 드나? 앱이 Redis에서 받아 오는 값을 열어봤다. 필요한 건 키 하나인데, 가져오는 건 수백 KB짜리 Map 전체였다.

## 1년에 한 번 바뀌는 값을 매번 읽었다

우리 서비스는 사용자 요청마다 연도별 기준값 같은 마스터 데이터를 읽는다. 크기는 수백 KB이고 갱신은 1년에 한 번이다. Redis에는 TTL을 24시간으로 걸어 뒀으니, 대부분의 요청에서 hit가 나는 것도 이상하지 않았다.

앱은 그 Map을 통째로 받아 역직렬화한 다음에야 필요한 키를 꺼냈다.

![키 하나를 쓰려고 매 요청마다 Redis에서 수백 KB Map을 받아 온다.](./01-per-request-roundtrip.svg)

DB 조회를 줄이려고 붙인 캐시는 잘 동작하고 있었다. 그 뒤에 남은 Redis 왕복과 Map 변환은 요청할 때마다 다시 하고 있었고. P95가 조금씩 밀릴 때도 이 경로는 그대로였다.

어디를 덜어낼 수 있을지 구간별 비용을 대략 잡아봤다. 아래 범위를 각각 측정해서 4~6ms를 분해한 것은 아니다.

- 같은 AZ 안에서 Redis를 왕복하는 시간: 0.3~1ms
- 수백 KB Map을 전송하는 시간: 1~수 ms
- `readValue`로 Map을 만드는 시간: 1~5ms
- 만들어진 Map에서 키 하나를 찾는 시간: 수 마이크로초

마지막에 키를 찾는 일보다, 그 앞에서 데이터를 옮기고 객체로 만드는 일이 훨씬 커 보였다.

<style>
.metric-fig{--fig-surface:#ffffff;--fig-ink:#0f172a;--fig-ink2:#334155;--fig-muted:#94a3b8;--fig-hair:#e6eaf1;--fig-baseline:#d0d7e2;--c-green:#16a34a;--c-greenink:#15803d;--c-red:#ef4444;--c-redink:#b91c1c;--c-blue:#2f6fed;--c-blueink:#1d4ed8;--c-amber:#d97706;--c-amberink:#b45309;margin:2.4em 0;border:1px solid var(--fig-hair);border-radius:18px;background:var(--fig-surface);padding:18px 20px 10px;overflow:hidden;box-shadow:0 1px 2px rgba(2,6,23,.05),0 14px 40px rgba(2,6,23,.09)}
.metric-fig svg{width:100%;height:auto;display:block;max-width:100%}
.metric-fig svg text{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace}
.metric-fig figcaption{font-size:13.5px;color:var(--fig-muted);line-height:1.6;padding:12px 2px 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.metric-fig figcaption b{color:var(--fig-ink2);font-weight:600}
@media (prefers-reduced-motion: reduce){.metric-fig svg animate,.metric-fig svg animateMotion{display:none}}
</style>

<figure class="metric-fig">
  <svg viewBox="0 0 660 244" role="img" aria-label="같은 요청이 위에서는 매번 Redis까지 왕복해 4~6ms를 내고 아래에서는 L1에서 Redis 왕복 없이 값을 찾는다" xmlns="http://www.w3.org/2000/svg">
    <text x="24" y="30" font-size="12" fill="var(--fig-muted)" font-weight="600">지금: 물 한 잔에 옆집까지</text>
    <rect x="24" y="44" width="120" height="52" rx="10" fill="none" stroke="var(--c-blue)" stroke-opacity="0.5"/>
    <text x="84" y="74" font-size="13" fill="var(--fig-ink)" text-anchor="middle" font-weight="700">앱</text>
    <rect x="516" y="44" width="120" height="52" rx="10" fill="none" stroke="var(--c-red)" stroke-opacity="0.5"/>
    <text x="576" y="74" font-size="13" fill="var(--fig-ink)" text-anchor="middle" font-weight="700">Redis</text>
    <line x1="150" y1="70" x2="510" y2="70" stroke="var(--fig-baseline)" stroke-dasharray="4 5"/>
    <circle r="6" fill="var(--c-red)">
      <animateMotion path="M152 70 L508 70" keyPoints="0;1;1;0;0" keyTimes="0;0.4;0.5;0.9;1" calcMode="linear" dur="2.8s" repeatCount="indefinite"/>
    </circle>
    <text x="330" y="58" font-size="11" fill="var(--c-redink)" text-anchor="middle" font-weight="700">+4~6ms
      <animate attributeName="opacity" values="0;0;1;0" keyTimes="0;0.84;0.92;1" dur="2.8s" repeatCount="indefinite"/>
    </text>
    <text x="24" y="148" font-size="12" fill="var(--fig-muted)" font-weight="600">L1 이후: 프로세스 내 조회</text>
    <rect x="24" y="162" width="120" height="60" rx="10" fill="none" stroke="var(--c-green)" stroke-opacity="0.6"/>
    <text x="84" y="184" font-size="13" fill="var(--fig-ink)" text-anchor="middle" font-weight="700">앱</text>
    <rect x="44" y="194" width="80" height="18" rx="5" fill="var(--c-green)" opacity="0.16"/>
    <text x="84" y="207" font-size="10" fill="var(--c-greenink)" text-anchor="middle" font-weight="700">L1</text>
    <circle cx="84" cy="203" r="0" fill="var(--c-green)" opacity="0.55">
      <animate attributeName="r" values="0;9;9;0;0" keyTimes="0;0.08;0.16;0.24;1" dur="2.8s" repeatCount="indefinite"/>
    </circle>
    <text x="160" y="206" font-size="11" fill="var(--c-greenink)" font-weight="700">Redis 왕복 0회
      <animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;0.1;0.2;0.3;1" dur="2.8s" repeatCount="indefinite"/>
    </text>
  </svg>
  <figcaption>위쪽은 Redis에서 값을 찾은 요청이다. 아래쪽은 같은 값을 L1에서 찾았을 때의 경로다. 이 요청은 Redis에 다녀올 필요가 없다.</figcaption>
</figure>

가령 왕복이 1ms이고 초당 요청이 100건이면, 요청별 왕복 시간을 더한 값만 초당 100ms다. 병렬로 처리하니 사용자가 100ms를 더 기다린다는 뜻은 아니다. 거의 바뀌지도 않는 데이터를 받으러 그만큼 자주 다녀온다는 뜻이다.

## Hash로 쪼개면 되잖아?

처음에는 Redis Hash를 생각했다. Map을 통째로 받으니까 느린 거면, 키별로 나눠서 하나만 가져오면 되겠다 싶었다. 자료를 찾고 키 마이그레이션 비용도 계산했다.

그러다 비용을 나눠 놓은 표를 다시 봤다.

```text
RTT       0.3 ~ 1 ms     ← Hash로 쪼개도 그대로
Payload   1 ~ 수 ms       ← Hash로 쪼개면 작아짐
Parse     1 ~ 5 ms       ← Hash로 쪼개면 거의 0
```

전송량과 파싱 비용은 줄어도 첫 줄은 남는다. 1년에 한 번 바뀌는 값을 쓰려고 매번 Redis에 가야 하나? Hash로 옮기는 작업은 미루고, 조회 횟수부터 줄여 보기로 했다.

Caffeine으로 앱 메모리에 두면 평소 요청은 간단해진다. 수백 KB 정도는 로컬에 두고 키를 꺼내면 된다. Redis 왕복도, 응답을 다시 파싱하는 일도 없다.

다만 새 버전을 배포하면 그 메모리는 비어 있다. 여러 pod이 동시에 뜬다면 첫 요청들이 같은 데이터를 DB에서 가져오려 할 수 있다. 이렇게 캐시가 비는 순간 요청이 한꺼번에 DB로 몰리는 게 cache stampede다. pod 수와 동시 요청 수에 따라 부하도 달라진다.

결국 Redis를 없애지는 않았다. 평소에는 Caffeine(L1)에서 읽고, 로컬에 값이 없을 때만 Redis(L2)를 보게 했다. Redis의 키 구조도 그대로 뒀다. Hash 마이그레이션 없이 적용하고 되돌릴 수 있는 쪽이었다.

![L1에서 hit면 왕복 없이 응답하고, miss일 때만 Redis와 분산 lock 뒤의 DB로 내려간다.](./02-two-level-cache.svg)

L1 적중률은 우선 99%로 가정했다. 그만큼의 요청은 프로세스 안에서 끝난다. 새 pod이 뜨거나 L1 TTL이 만료되면 Redis에서 채우고, 거기에도 없을 때만 lock을 잡아 DB로 간다. 실제 적중률은 적용한 뒤에 봐야 한다.

```kotlin
override fun findByYearAndKey(year: Int, key: String): Result<Record, ReadError> {
    val map = l1.get(year)                // Caffeine LoadingCache.get()
    return map[key]
        ?.let { Result.Ok(it) }
        ?: Result.Err(ReadError.NotFound("year=$year, key=$key"))
}
```

## 내가 잡은 lock이 아직 내 것일까

배포 직후처럼 L1이 비었을 때 L2까지 비어 있다면, 모든 pod이 DB를 읽지 않도록 막아야 했다. 먼저 lock을 얻은 요청이 조회해서 L2를 채우고, 나머지는 50ms 간격으로 다섯 번 L2를 확인하게 했다. 그때까지도 값이 없으면 DB를 직접 읽는다. 끝없이 기다리지는 않지만 조회가 겹칠 여지는 남긴 셈이다.

```kotlin
val acquired = redis.opsForValue()
    .setIfAbsent(lockKey, podId, Duration.ofSeconds(10)) ?: false

if (acquired) {
    return try {
        val rows = delegate.findAllByYear(year)
        if (rows.isNotEmpty()) cacheToL2(year, rows)
        Result.Ok(rows)
    } finally {
        redis.execute(RELEASE_LOCK, listOf(lockKey), podId)  // Lua compare-and-del
    }
}

// lock을 못 잡은 pod은 L2를 잠깐 polling
repeat(5) {
    Thread.sleep(50)
    readL2(year)?.let { return Result.Ok(it.values.toList()) }
}
```

처음 짠 해제 코드는 `redis.del(key)` 한 줄이었다. 내가 잡았으니 내가 지우면 되겠지 했다. 그런데 lock에도 TTL이 있다. 조회가 오래 걸려 TTL을 넘긴 뒤에도 그 키가 내 것일까?

staging에서 TTL을 일부러 1초로 줄여 돌려봤다.

![모래시계가 1초 만에 다 떨어져 다른 작업자가 자기 자물쇠를 건 사물함에, 늦게 돌아온 첫 작업자가 절단기로 그 자물쇠를 끊어 낸다.](./scene-expired-padlock-cutter.webp)

DB를 읽는 사이 lock이 만료됐다. 다른 pod이 그 키로 새 lock을 잡았고, 뒤늦게 조회를 끝낸 원래 pod이 `del`로 그것까지 지웠다. 이제 다른 요청도 lock을 얻어 DB에 갈 수 있었다.

값을 확인한 다음 지우는 것으로는 부족했다. 두 명령 사이에도 다른 요청이 들어올 수 있어서, Lua로 `if get(key) == podId then del`을 한 번에 실행하도록 바꿨다.

위 코드를 다시 보면 비교하는 값이 `podId`다. 다른 pod의 lock은 가릴 수 있지만, 같은 pod에서 잡은 두 번의 lock은 구분하지 못한다.

예를 들어 같은 pod의 요청 A가 DB를 읽는 데 10초 넘게 걸렸다고 하자. lock이 만료되고 요청 B가 다시 잡아도 값은 같은 `podId`다. A가 늦게 끝나 해제 코드를 실행하면 B의 lock을 지울 수 있다. 획득할 때마다 UUID 같은 새 토큰을 저장하고 그 값으로 비교해야 하는 이유다. Redis 문서도 모든 클라이언트와 모든 lock 요청에 걸쳐 고유한 값을 요구한다.

토큰을 바꿔도 이미 시작한 DB 조회까지 멈추지는 않는다. A의 lock이 만료된 뒤 B가 조회를 시작하면 둘은 여전히 겹친다. Redis 문서에서 말하는 상호 배제도 lock의 유효 시간 안에서다. `findAllByYear`가 운영에서 10초를 넘길 수 있는지는 조회 시간 분포로 따로 확인해야 한다. 위 코드의 해제 문제와 긴 조회의 중첩은 둘 다 남아 있다.

## 오타를 고쳤는데 1분을 기다리라고 하면

로컬에 값을 두고 나니 갱신할 때가 걸렸다. L1 TTL을 1분으로 두면 결국 새 값을 읽기는 한다. 그래도 운영자가 마스터 데이터의 오타를 방금 고쳤다면 바로 반영하고 싶었다. 정기 갱신이 연 1회인 데이터라 고치지 않은 오타는 1년 내내 나갈 수도 있다.

운영 화면에서 저장할 때 Redis Pub/Sub으로 `PUBLISH "{year}"`를 보내고, 각 pod이 해당 연도의 L1 항목을 지우게 했다.

```kotlin
override fun onMessage(message: Message, pattern: ByteArray?) {
    val body = String(message.body)
    when {
        body == "ALL" -> l1.invalidateAll()
        body.toIntOrNull() != null -> l1.invalidate(body.toInt())
        else -> log.warn("invalid invalidation body={}", body)
    }
}
```

문제는 구독 연결이 끊겨 있을 때다. Pub/Sub은 그동안 놓친 메시지를 다시 보내주지 않는다. 무효화 메시지가 한 번 발행됐다고 모든 pod이 받았다고 볼 수는 없었다.

그래서 재연결한 listener는 `invalidateAll()`을 호출하도록 했다. 놓친 메시지가 있더라도 기존 값을 계속 쓰지는 않게 하려는 것이다. L1의 1분 TTL도 그대로 남겼다. 메시지를 받지 못한 pod에서 최대 1분 동안 옛 값이 보이는 것은 감수했다.

그럼 다른 조회에도 이 캐시를 붙여도 될까. 닉네임을 바꾼 사용자가 다른 pod에 붙으면 옛 닉네임을 보고, 외부 서비스를 방금 연동한 사람은 여전히 미연동 화면을 볼 수 있다. 두 경우에는 1분이 꽤 길다.

| Reader | 적용 | 이유 |
|---|---|---|
| 마스터 데이터 (이번 reader) | OK | 연 1회 갱신, 사용자 액션 인과 없음 |
| `UserProfileReader` | X | 사용자가 직접 수정. 변경 직후 이전 값 노출 |
| `ExternalLinkConnectionReader` | X | "방금 연동했는데 미연동" 상태 반영 지연 |

이번 마스터 데이터에는 그 지연을 허용했다. 사용자가 직접 바꾼 결과를 바로 확인하는 닉네임과 연동 상태에는 적용하지 않았다.

## 아직 Redis로 가는 요청은 얼마나 될까

이번에 정한 조건을 모으면 이렇다.

| 결정 | 얻은 것 | 포기한 것 |
|---|---|---|
| L1 + L2 2단 | L1 적중 요청은 Redis 왕복과 응답 파싱 0회 | 메시지 손실 시 최대 1분 stale |
| L2 키 스키마 그대로 유지 | 마이그레이션 0, rollback 한 줄 | L2 hit path 추가 튜닝 |
| 분산 lock + Lua compare-and-del | L2에 값이 채워지면 기다리던 요청이 DB 조회를 생략 | `podId` 비교라 같은 pod의 이전 획득과 새 획득을 구분 못 함, TTL을 넘긴 조회는 다음 조회와 겹침 |
| L1 TTL 1분 + Pub/Sub | 메시지를 받은 pod은 해당 연도의 L1 항목을 지움 | 메시지를 놓친 pod에서는 최대 1분 동안 옛 값이 보임 |

`maximumSize(4)`는 아직 “당년+전년+이전년+여유”로 잡은 값이다. 측정해서 나온 크기는 아니어서 eviction 메트릭이 쌓이면 다시 봐야 한다. circuit breaker 임계도 Resilience4j 기본값을 쓰고 있다.

처음 생각했던 Hash 분리는 L1의 실제 적중률을 본 뒤에 결정하기로 했다. Redis까지 가는 요청이 거의 없으면 줄일 전송량도 작아진다. 반대로 자주 내려간다면 그때는 처음 펼쳤던 비용표를 다시 볼 일이다.

적중률 99.9%를 보고 지나쳤던 건, 값을 찾고도 매번 내고 있던 왕복과 파싱 비용이었다. L1에서 찾은 요청에서는 그 둘을 덜어냈다. 다만 사용자 응답의 P95가 얼마나 바뀌었는지는 아직 말할 수 없다. L1 전후를 같은 구간과 집계 기준으로 재야 한다.

## 참고자료

- [Redis, Distributed Locks with Redis](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)

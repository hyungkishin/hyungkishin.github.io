---
title: "첫 호출 지연과 반복 연결 실패를 구분한 과정"
description: "S3는 첫 호출만 느렸고 외부 OCR 연결은 여러 번 호출해도 끊겼다. 요청별 로그에서 두 증상을 구분했다."
date: 2026-05-02
update: 2026-11-15
tags:
- JVM
- ColdStart
- Warmup
- JIT
- TLS
- Spring
- Kotlin
---

S3 업로드가 처음에만 느렸다. 앱을 띄우고 바로 호출하면 5초 만에 타임아웃이 났는데, 몇 번 더 부르면 0.3초쯤 걸렸다.

아, cold start네. 미리 한 번 호출해 두면 되겠다.

같은 앱에서 실패하던 OCR에도 이 생각을 가져갔다. S3와 같은 문제인지 확인하기도 전에.

## 두 번째 업로드는 887ms였다

Spring과 JDK 21로 만든 앱이 EKS에서 돌고 있었다. 외부 호출은 S3 업로드, OCR API, 사내 LLM Proxy 세 갈래였다. 먼저 S3 업로드 로그를 봤다.

```text
1st call: 5,001ms (timeout)
2nd call:   887ms
3rd call:   410ms
5th call:   330ms
10th call:  310ms
```

![호출 횟수별 응답 시간](./01-call-count-response-time.svg)

첫 호출은 5,001ms에 타임아웃이 났다. 두 번째는 887ms에 성공했고, 다섯 번째와 열 번째는 0.3초대였다. 처음 한 번 준비할 일이 많다는 의심은 이 숫자에서 나왔다.

S3 클라이언트에 열린 연결이 없으면 주소를 찾고 TCP 연결과 TLS 핸드셰이크를 거쳐야 한다. IRSA의 임시 자격증명을 처음 받는 일도 있을 수 있다. 다음 요청은 연결이나 캐시된 자격증명을 다시 쓸 수 있다. 앱 안에서도 처음 읽는 클래스와 지연 초기화하는 빈이 있을 테고.

그중 무엇이 5초를 썼을까. 업로드 로그에는 전체 시간만 있었다. STS에서 몇 초를 썼는지, JIT 컴파일을 기다린 시간이 있었는지는 저 숫자로 알 수 없었다.

네트워크 구간을 나눠 보려면 같은 Pod에서 curl로 아래 시간을 확인할 수 있다. 여기서는 진단에 쓸 명령만 적는다. 당시 실행 결과가 남아 있는 것은 아니다.

![curl 시간 변수 의미](./04-curl-time-variables.svg)

```bash
curl -w "
  DNS:           %{time_namelookup}s
  CONNECT:       %{time_connect}s
  SSL_HANDSHAKE: %{time_appconnect}s
  TTFB:          %{time_starttransfer}s
  TOTAL:         %{time_total}s
" -s -o /dev/null https://...
```

이 값들은 모두 요청을 시작한 시점부터 잰 누적 시간이다. TLS 구간만 보려면 `time_appconnect - time_connect`를 계산해야 한다. 그 뒤 첫 바이트를 받을 때까지도 요청 전송과 서버 처리, 응답이 돌아오는 시간이 섞여 있다. curl만으로 서버 내부의 처리 시간을 떼어낼 수는 없다.

## 첫 업로드보다 먼저 S3를 불렀다

S3에는 앱이 뜬 뒤 `HeadBucket`을 보내는 코드를 넣었다. 사용자의 첫 업로드가 오기 전에 클라이언트를 한 번 쓰려는 것이었다.

```kotlin
@Component
class S3Warmup(
    private val s3Service: S3Service?,
) : ApplicationListener<ApplicationReadyEvent> {

    private val log = LoggerFactory.getLogger(javaClass)

    override fun onApplicationEvent(event: ApplicationReadyEvent) {
        val s3 = s3Service ?: return
        // 앱 시작 스레드는 HeadBucket 응답을 기다리지 않는다.
        CompletableFuture.runAsync {
            runCatching { s3.warmupHeadBucket() }
                .onFailure { log.warn("S3 warmup failed (ignored): {}", it.message) }
        }.orTimeout(10, TimeUnit.SECONDS)
    }
}
```

![warmup 전후 응답 시간](./05-warmup-effect.svg)

warmup 뒤 첫 업로드는 320ms에 성공했다. 다만 앞의 5,001ms와 그대로 빼서 비교할 수는 없다. 그 숫자는 성공할 때까지 걸린 시간이 아니라, 우리가 정한 5초 제한에 걸려 끝난 시각이다. 얼마나 더 기다렸으면 성공했을지는 모른다. 비교할 때 timeout을 임시로 30초로 늘린 이유다.

코드의 `orTimeout(10, TimeUnit.SECONDS)`도 별개다. 10초가 지나면 future를 예외로 완료하지만, 이미 실행 중인 `HeadBucket` 호출까지 그 자리에서 멈추지는 않는다.

## OCR은 두 번째에도 끊겼다

S3에서 효과를 봤으니 OCR도 같겠거니 했다. OCR에 warmup을 넣고 나서야 호출별 결과를 나란히 봤다.

| 외부 호출 | 첫 호출 | 두 번째 | 패턴 |
|---|---|---|---|
| S3 PutObject | 5001ms timeout | 887ms 성공 | 두 번째 성공 |
| 외부 OCR API | 130ms RST | 130ms RST | 두 번 모두 연결 실패 |
| 사내 LLM Proxy | 정상 | 정상 | 무관 |

OCR은 130ms였다. 두 번 다. S3의 두 번째 업로드가 성공한 887ms보다도 짧았다.

오래 걸려서 실패한 게 아니었네. 약 130ms 만에 연결이 리셋(RST)된 것이었다.

![복도에서 두 문을 두 번씩 두드리는데 왼쪽 문은 두 번째에 열리고 오른쪽 문은 두 번 다 곧바로 닫혀 스톱워치에 똑같이 130ms가 찍힌다.](./scene-two-doors-stopwatch.webp)

S3는 두 번째부터 업로드했고 OCR은 두 번째에도 연결이 끊겼다. 첫 호출을 미리 보내 두면 된다는 설명은 여기서 더 갈 수 없었다.

<style>
.metric-fig{--fig-surface:#ffffff;--fig-ink:#0f172a;--fig-ink2:#334155;--fig-muted:#94a3b8;--fig-hair:#e6eaf1;--fig-baseline:#d0d7e2;--c-green:#16a34a;--c-greenink:#15803d;--c-red:#ef4444;--c-redink:#b91c1c;--c-blue:#2f6fed;--c-blueink:#1d4ed8;--c-amber:#d97706;--c-amberink:#b45309;margin:2.4em 0;border:1px solid var(--fig-hair);border-radius:18px;background:var(--fig-surface);padding:18px 20px 10px;overflow:hidden;box-shadow:0 1px 2px rgba(2,6,23,.05),0 14px 40px rgba(2,6,23,.09)}
.metric-fig svg{width:100%;height:auto;display:block;max-width:100%}
.metric-fig svg text{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace}
.metric-fig figcaption{font-size:13.5px;color:var(--fig-muted);line-height:1.6;padding:12px 2px 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.metric-fig figcaption b{color:var(--fig-ink2);font-weight:600}
@media (prefers-reduced-motion: reduce){.metric-fig svg animate,.metric-fig svg animateMotion{display:none}}
</style>

<figure class="metric-fig">
  <svg viewBox="0 0 660 250" role="img" aria-label="S3는 첫 업로드가 타임아웃이었고 두 번째는 887ms에 성공했다. 외부 OCR은 두 번 모두 130ms 만에 연결이 끊겼다." xmlns="http://www.w3.org/2000/svg">
    <text x="40" y="26" font-size="12" fill="var(--fig-muted)" font-weight="600">S3 업로드</text>
    <line x1="40" y1="110" x2="360" y2="110" stroke="var(--fig-baseline)"/>
    <rect x="40" y="42" width="22" height="68" rx="2" fill="var(--c-amber)"><animate attributeName="opacity" values="0.4;1;1" dur="2s" repeatCount="indefinite"/></rect>
    <rect x="90" y="98" width="22" height="12" rx="2" fill="var(--c-green)"><animate attributeName="opacity" values="0.4;1;1" dur="2s" repeatCount="indefinite"/></rect>
    <rect x="140" y="104" width="22" height="6" rx="2" fill="var(--c-green)"><animate attributeName="opacity" values="0.4;1;1" dur="2s" repeatCount="indefinite"/></rect>
    <rect x="190" y="105" width="22" height="5" rx="2" fill="var(--c-green)"><animate attributeName="opacity" values="0.4;1;1" dur="2s" repeatCount="indefinite"/></rect>
    <rect x="240" y="106" width="22" height="4" rx="2" fill="var(--c-green)"><animate attributeName="opacity" values="0.4;1;1" dur="2s" repeatCount="indefinite"/></rect>
    <text x="51" y="127" text-anchor="middle" font-size="11" fill="var(--fig-ink2)">1차</text>
    <text x="101" y="127" text-anchor="middle" font-size="11" fill="var(--fig-ink2)">2차</text>
    <text x="151" y="127" text-anchor="middle" font-size="11" fill="var(--fig-ink2)">3차</text>
    <text x="201" y="127" text-anchor="middle" font-size="11" fill="var(--fig-ink2)">5차</text>
    <text x="251" y="127" text-anchor="middle" font-size="11" fill="var(--fig-ink2)">10차</text>
    <text x="70" y="51" font-size="11" fill="var(--c-amberink)">5,001ms 타임아웃</text>
    <text x="380" y="82" font-size="12" fill="var(--c-greenink)">2차 887ms 성공</text>
    <text x="380" y="104" font-size="12" fill="var(--c-greenink)">5차 330ms, 10차 310ms</text>
    <text x="40" y="150" font-size="12" fill="var(--fig-muted)" font-weight="600">OCR 연결 두 번 (원인 확인 중)</text>
    <line x1="40" y1="228" x2="360" y2="228" stroke="var(--fig-baseline)"/>
    <rect x="40" y="218" width="22" height="10" rx="2" fill="var(--c-red)"><animate attributeName="opacity" values="0.4;1;1" dur="2s" repeatCount="indefinite"/></rect>
    <rect x="90" y="218" width="22" height="10" rx="2" fill="var(--c-red)"><animate attributeName="opacity" values="0.4;1;1" dur="2s" repeatCount="indefinite"/></rect>
    <text x="51" y="245" text-anchor="middle" font-size="11" fill="var(--fig-ink2)">1차</text>
    <text x="101" y="245" text-anchor="middle" font-size="11" fill="var(--fig-ink2)">2차</text>
    <rect x="420" y="196" width="128" height="24" rx="7" fill="var(--c-red)" opacity="0.14"/>
    <text x="484" y="212" font-size="11" fill="var(--c-redink)" text-anchor="middle" font-weight="700">반복 호출
      <animate attributeName="opacity" values="1;1;0.3;1;1" keyTimes="0;0.7;0.75;0.8;1" dur="7s" repeatCount="indefinite"/>
    </text>
    <text x="484" y="234" font-size="10.5" fill="var(--fig-muted)" text-anchor="middle">변화 없음</text>
  </svg>
  <figcaption>S3는 두 번째부터 업로드에 성공했다. OCR은 warmup 뒤에도 약 130ms 만에 연결이 끊겼다.</figcaption>
</figure>

이제는 앱을 더 워밍업할 일이 아니라 outbound 정책과 네트워크 경로를 확인할 일이었다. 사내 LLM Proxy 호출은 정상이었다. 같은 앱의 외부 호출이라고 한데 묶을 수 없었다.

| 외부 호출 | 진단 | 처방 |
|---|---|---|
| S3 PutObject | 첫 호출 지연, warmup 후 첫 업로드 성공 | warmup 코드 추가 |
| 외부 OCR API | Outbound 차단 의심 (확인 중) | SRE 담당자에게 확인 요청, ServiceEntry 등록 요청 |
| 사내 LLM Proxy | 무관 | 그대로 유지 |

의심한 곳은 Istio 사이드카였다. outbound 정책이 `REGISTRY_ONLY`라면 레지스트리에 없는 호스트로 요청을 보내지 않는다. 기본값인 `ALLOW_ANY`라면 통과한다. 어느 쪽인지에 따라 ServiceEntry가 없는 것의 의미부터 달라진다.

SRE 담당자에게 확인과 ServiceEntry 등록을 요청했다. 다만 요청을 보냈다고 원인을 찾은 것은 아니었다. 우리 클러스터에 적용된 정책, 같은 시각 프록시가 요청을 보낸 위치를 봐야 했다. 130ms가 반복된다는 사실만으로 어디서 차단했는지는 정할 수 없다.

S3와 OCR을 한 번씩 더 불러 본 결과만 먼저 비교했어도 같은 warmup을 넣지는 않았을 것이다. 내가 먼저 붙인 cold start라는 이름이 두 번째 실패를 확인하는 것보다 빨랐다.

## 준비됐다는 말에도 조건이 있었다

K8s readiness probe를 통과하면 Pod로 트래픽을 보낼 수 있다. 그렇다고 그 Pod의 커넥션 풀이 이미 차 있거나 JIT 컴파일이 충분히 진행됐다는 뜻은 아니다. 롤링 업데이트에서 트래픽을 받을 수 있는 상태와, 첫 업로드가 빠른 상태는 각각 확인해야 했다.

로컬에서 비교할 때도 실행 옵션이 걸린다. IDEA의 Spring Boot 시작 최적화를 켜면 `-XX:TieredStopAtLevel=1`이 붙는다. 그 JVM은 C2까지 컴파일하지 않는다. 로컬과 서버의 두 번째 호출을 비교하려면 실행한 JAR뿐 아니라 JVM 옵션도 맞춰야 한다.

S3에는 `HeadBucket`을 미리 보내는 코드가 남았다. OCR은 ServiceEntry 등록 요청까지 했고, OkHttp connect/read timeout 설정도 할 일로 남아 있다.

등록 뒤 같은 Pod에서 다시 부르면 OCR도 성공했을까? 그 결과는 당시 기록에 없다.

## 참고자료

- [Istio 문서: Accessing External Services](https://istio.io/latest/docs/tasks/traffic-management/egress/egress-control/)
- [curl 매뉴얼, 요청 단계별 누적 시간](https://curl.se/docs/manpage.html#-w)
- [Java 21 CompletableFuture.orTimeout](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/CompletableFuture.html#orTimeout(long,java.util.concurrent.TimeUnit))
- [IntelliJ IDEA의 Spring Boot 실행 옵션](https://www.jetbrains.com/help/idea/run-debug-configuration-spring-boot.html)

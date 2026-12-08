---
title: "키워드 학습 3편: JIT과 하드웨어"
description: "딱 한 번 호출되는 main은 언제 컴파일될까? PrintCompilation 출력의 % 한 글자에서 시작해 『Optimizing Cloud Native Java』 6장과 7장의 키워드 35개를 문제로 풀고, 접힌 답을 출력과 플래그로 확인하는 문제집."
date: 2026-11-11
update: 2026-12-08
tags:
  - 독서
  - JVM
  - JIT

---

루프를 100만 번 도는 `main`은 딱 한 번 호출된다. JIT이 자주 호출되는 메서드를 컴파일한다면 이 `main`은 끝까지 인터프리터에 남아야 하는데, `PrintCompilation` 출력에는 C2까지 올라간 줄이 찍힌다. 6장 JVM 코드 실행과 7장 하드웨어와 OS의 키워드 35개를 그 출력을 읽는 문제에서 시작해 묶었다.

질문만 보고 먼저 답해 본 뒤 접힌 답을 연다. "로컬 값"은 Temurin 25.0.4.1을 macOS aarch64(12코어)에서 `java -XX:+PrintFlagsFinal -version`으로 출력했을 때의 기본값이다.

## 6장. 바이트코드는 언제 기계어가 될까

### 6-01 [증명] 아래 출력 예시에서 한 번 호출된 main은 어떤 컴파일러로 컴파일됐을까?

<details>
<summary>답 보기</summary>

루프를 100만 번 도는 `main`에 `-XX:+PrintCompilation`을 켜면 이런 줄이 찍힌다. 앞의 타임스탬프와 컴파일 ID 칸은 실행마다 달라서 비워 뒀다.

```text
<ms> <id> %     3       Main::main @ 4 (32 bytes)
<ms> <id> %     4       Main::main @ 4 (32 bytes)
```

C1(tier 3)과 C2(tier 4)다. `PrintCompilation`은 컴파일 이벤트를 한 줄씩 찍는 플래그이고, 칼럼은 왼쪽부터 타임스탬프(ms), 컴파일 ID, 속성, tier, 메서드 이름, 바이트코드 크기다.

속성 칸에는 `%`(OSR), `s`(synchronized), `!`(예외 핸들러), `n`(네이티브)이 찍힌다. 이 출력을 읽는 문제에서 `%`와 `@ 4`는 맞게 읽었는데, tier 칸의 3과 4는 "루프를 4번 탄 것"으로 읽었다. 3은 C1, 4는 C2다.

<details>
<summary>꼬리 문제. 운영에서도 PrintCompilation을 켜야 할까?</summary>

운영에서는 오버헤드가 적은 JFR의 compilation 이벤트를 쓴다.

</details>

</details>

### 6-02 [메커니즘] 위 출력의 `% 3 ... @ 4`에서 `%`와 `@ 4`는 무엇을 뜻할까?

<details>
<summary>답 보기</summary>

`%`는 OSR(On-Stack Replacement) 컴파일이고, `@ 4`는 OSR로 진입하는 바이트코드 위치(bci)다. OSR은 루프 반복 횟수가 임계값을 넘으면 실행 중인 프레임을 컴파일된 코드로 갈아 끼우는 기능이다. 같은 `main`을 `javap -c`로 열면 루프 끝의 `goto 4`가 루프 헤더인 bci 4로 돌아간다.

컴파일을 일으키는 건 호출 횟수가 아니라 루프를 도는 횟수다. 루프가 한 바퀴 돌 때마다 뒤로 점프하는 back-edge가 하나씩 세어지고, 100만 번 도는 루프는 문턱을 금방 넘는다. 먼저 C1이 tier 3로 OSR 컴파일(`% 3`)하고, 이어서 C2가 tier 4로 다시 OSR 컴파일(`% 4`)한다.

![tier 0 인터프리터, tier 3 C1 OSR, tier 4 C2 OSR 상자 사이를 Tier3BackEdgeThreshold 60,000과 Tier4BackEdgeThreshold 40,000이 잇는다. main 안의 루프는 bci 4 루프 헤더에서 % 3 줄이 찍힐 때 C1 코드로, % 4 줄이 찍힐 때 C2 코드로 옮겨 간다.](./tiered-osr.svg)

이 설명을 듣고 나서도 "한 번 호출되고 루프를 500만 번 도는 `main`"을 인터프리터라고 답했다. 호출 횟수만 보고 루프 바퀴 수를 빠뜨렸다. 기준이 둘이라는 걸 표로 적고 나서야 판별 문제 세 개를 다 맞혔다.

| 호출 횟수 | 루프 반복 | 어떻게 되나 |
| --- | --- | --- |
| 많음 | 적음 | 메서드 단위 일반 컴파일 |
| 적음 | 적음 | 인터프리터에 남음 |
| 적음 | 많음 | OSR로 실행 중에 교체 |

<details>
<summary>꼬리 문제. 레코드마다 handle(record)를 부르는 루프에서, handle은 왜 OSR 대상이 아닐까?</summary>

`handle`은 레코드마다 호출돼 호출 횟수 임계값을 넘으니 일반 컴파일이다. OSR은 루프를 품은 바깥 메서드 쪽 얘기다.

내 답은 "일반 메서드라 메서드 영역에 있어서"였다. 결론은 맞았지만 근거가 틀렸다. 모든 메서드의 바이트코드는 메서드 영역(메타스페이스)에 있다. 이날 공부를 마치며 남긴 말은 "너무 어렵다"였다.

</details>

</details>

### 6-03 [정의] HotSpot에 컴파일러가 둘인 이유는?

<details>
<summary>답 보기</summary>

시작 속도와 최고 속도를 둘 다 얻으려는 구조다. C1은 빨리 컴파일하고 프로파일을 모은다. C2는 그 프로파일로 느리지만 강하게 최적화한다.

Tiered는 0(인터프리터)에서 3(C1과 프로파일)을 거쳐 4(C2)로 옮겨 가는 방식이다. C1이 먼저 컴파일해 인터프리터보다 빨라지고, 그동안 모은 프로파일로 C2가 다시 컴파일한다. 6-01의 `3`과 `4`가 이 tier 번호이고, 로컬 값은 `TieredStopAtLevel=4`다.

<details>
<summary>꼬리 문제. tier 3에 "프로파일"이 붙은 이유는?</summary>

C2가 쓸 프로파일을 이 단계에서 모으기 때문이다. 6-08의 PGO가 이 기록을 쓴다.

</details>

</details>

### 6-04 [증명] 메서드는 몇 번 호출되면 컴파일될까? 로컬 JVM의 실제 값은?

<details>
<summary>답 보기</summary>

tier 0에서 3으로는 호출 200번, tier 3에서 4로는 5000번이다. 실제로는 호출 횟수와 back-edge 횟수를 합친 조건이고, 컴파일 큐 길이에 따라 조정된다.

| 플래그 | 로컬 값 | 쓰이는 곳 |
| --- | --- | --- |
| `Tier3InvocationThreshold` | 200 | 호출 횟수로 tier 0에서 3으로 |
| `Tier4InvocationThreshold` | 5000 | 호출 횟수로 tier 3에서 4로 |
| `Tier4CompileThreshold` | 15000 | 호출과 루프를 합친 횟수로 tier 3에서 4로 |
| `Tier3BackEdgeThreshold` | 60000 | 루프 반복으로 OSR tier 3 |
| `Tier4BackEdgeThreshold` | 40000 | 루프 반복으로 OSR tier 4 |
| `CompileThreshold` | 10000 | tiered를 끈 모드에서 쓰는 별개 값 |

흔히 듣는 "2만 번"은 위 값 어디와도 같지 않다. 외운 숫자보다 내 JVM에서 `PrintFlagsFinal`로 확인한 값으로 말한다.

<details>
<summary>꼬리 문제. 하루에 3번 불리는 메서드도 언젠가는 컴파일될까?</summary>

내 첫 답은 "하루에 3번이어도 횟수는 똑같으니 일반 컴파일"이었다. 카운터는 JVM이 시작된 뒤로 누적되니 200번에 닿으려면 약 67일이 걸린다. 그 사이 배포로 재시작하면 카운터는 0부터라, 그런 메서드는 계속 인터프리터로 돈다. 몇 번 불렸느냐보다 얼마나 빨리 쌓이느냐가 컴파일 여부를 정한다.

</details>

</details>

### 6-05 [메커니즘] invokestatic과 invokevirtual은 무엇을 기준으로 나뉠까?

<details>
<summary>답 보기</summary>

대상을 언제 알 수 있느냐다. invokestatic은 객체 없이 링크 시점에 대상이 정해지는 정적 호출이다. invokevirtual은 receiver의 런타임 타입으로 vtable에서 구현을 고르는 호출이다.

invokespecial이 생성자 호출이라는 건 맞혔지만, 나머지 둘은 "invokestatic은 런타임에 실제 타입을 봐야 한다", "invokevirtual은 객체가 필요해서"라고 답했다. 근거가 서로 뒤바뀌어 있었다. 객체가 없으니 런타임 타입을 볼 일이 없는 쪽이 static이다. invokespecial은 생성자와 private, super 호출이고, invokeinterface는 인터페이스 메서드 호출이다. 호출부의 명령은 `javap -c`로 본다.

<details>
<summary>꼬리 문제. invokeinterface는 invokevirtual보다 비쌀 수 있다. 왜일까?</summary>

인터페이스는 여러 클래스 계층에 걸쳐 구현되니, 같은 메서드가 구현 클래스마다 같은 vtable 인덱스에 있다는 보장이 없다. 그 차이를 어떻게 메우는지까지는 확인하지 못했다.

</details>

</details>

### 6-06 [메커니즘] invokevirtual은 런타임에 구현 메서드를 어떻게 찾을까?

<details>
<summary>답 보기</summary>

객체 헤더의 klass word에서 클래스 메타데이터를 찾고, 그 안의 vtable에서 메서드 번호(인덱스)로 구현을 꺼낸다. vtable은 상속 순서대로 메서드를 배치해서, 같은 메서드는 하위 클래스에서도 같은 인덱스에 있다.

[2편](/books/keyword-study/02-jvm-gc/) 4-04의 mark word와 klass word가 여기서 쓰인다. 한 번 틀렸던 연결이다.

<details>
<summary>꼬리 문제. 가상 호출은 항상 vtable을 거칠까?</summary>

아니다. 한 호출 지점에 항상 같은 타입만 오면 JIT이 직접 호출로 바꾼다(6-08).

</details>

</details>

### 6-07 [증명] 람다를 쓴 클래스를 javap -c -v로 열면 무엇이 보일까?

<details>
<summary>답 보기</summary>

`invokedynamic #0:run`과 `BootstrapMethods` 속성이다. 람다는 invokedynamic으로 컴파일되고, 첫 실행 때 부트스트랩 메서드가 실제 호출 대상을 만들어 호출 지점에 연결한다.

앞의 네 명령은 대상을 링크 시점이나 런타임 타입으로 정한다. invokedynamic은 그 연결 방법 자체를 첫 실행 때 코드로 정한다. 익명 클래스 파일을 미리 만들지 않으니 클래스 파일이 줄고, 구현 전략을 JVM이 나중에 바꿀 수 있다.

<details>
<summary>꼬리 문제. 람다 말고도 invokedynamic이 쓰이는 곳은?</summary>

문자열 연결이다. JDK 9부터 invokedynamic으로 컴파일된다(JEP 280).

</details>

</details>

### 6-08 [메커니즘] JIT이 AOT보다 빠를 수 있는 근거는?

<details>
<summary>답 보기</summary>

실행 중에 모은 프로파일이다. PGO(Profile-Guided Optimization)는 어떤 타입이 오는지, 어떤 분기를 자주 타는지 같은 프로파일로 최적화한다. 한 호출 지점에 항상 같은 타입만 오면(monomorphic) 가상 호출을 직접 호출로 바꾸고 인라이닝한다.

이 판단의 근거는 2편 3-08에서 본 MethodData의 receiver 클래스 기록이다. AOT는 실행 전에 컴파일하니 이 기록이 없다.

<details>
<summary>꼬리 문제. 프로파일로 세운 가정이 틀리면?</summary>

역최적화로 되돌아간다(6-09).

</details>

</details>

### 6-09 [증명] PrintCompilation 출력에 `made not entrant`가 찍혔다. 무슨 일이 일어난 걸까?

<details>
<summary>답 보기</summary>

역최적화(deoptimization)다. JIT이 세운 가정이 깨져서 컴파일된 코드를 버리고 인터프리터로 돌아갔다. 새 타입이 나타나거나 안 타던 분기가 실행되면 가정이 깨진다.

투기적 최적화의 안전장치다. 역최적화도 safepoint를 쓴다(2편 5-02).

<details>
<summary>꼬리 문제. 역최적화가 잦으면 어떻게 될까?</summary>

컴파일과 되돌리기를 반복하면서 성능이 출렁인다. 임계값을 낮춰 프로파일이 덜 쌓인 상태로 컴파일하면 이쪽으로 이어질 수 있다. 실제 효과는 측정해 봐야 안다.

</details>

</details>

### 6-10 [정의] JIT 최적화에서 가장 먼저 일어나야 하는 것은?

<details>
<summary>답 보기</summary>

인라이닝이다. 호출을 호출된 메서드의 본문으로 바꿔서 호출 비용을 없앤다. 이게 먼저 돼야 탈출 분석, 상수 전파, 불필요한 검사 제거가 메서드 경계를 넘어 적용된다.

| 플래그 | 로컬 값 |
| --- | --- |
| `MaxInlineSize` | 35 (바이트코드 바이트) |
| `FreqInlineSize` | 325 |
| `MaxInlineLevel` | 15 |

실제로 무엇이 인라이닝됐는지는 `-XX:+UnlockDiagnosticVMOptions -XX:+PrintInlining`으로 본다. 인라이닝이 막히면 뒤에 오는 최적화도 같이 막힌다. 2편 3-18의 JNI 경계가 그런 자리다.

<details>
<summary>꼬리 문제. "메서드를 쪼개면 느려진다"는 말은 왜 틀렸을까?</summary>

작은 메서드는 인라이닝되고, 큰 메서드가 한도에 걸린다. [1편](/books/keyword-study/01-performance/) 1-11의 오래된 성능 팁이다.

</details>

</details>

### 6-11 [메커니즘] 로그에 "CodeCache is full. Compiler has been disabled"가 찍혔다. 서비스는 바로 느려질까?

<details>
<summary>답 보기</summary>

바로는 아니다. 그래서 알아채기 어렵다. Code Cache는 JIT이 만든 기계어를 저장하는 힙 밖 영역이고, 가득 차면 JIT 컴파일이 멈춘다. 이미 컴파일된 코드는 그대로 돌고, 새로 뜨거워진 코드만 인터프리터에 남아 성능이 서서히 떨어진다.

로컬 크기는 `ReservedCodeCacheSize=251674624`(240MB)다. 사용량은 `jcmd <pid> Compiler.codecache`로 본다. 2편 3-09 그림에서 힙 밖 420m를 나눠 쓰던 항목 가운데 하나다.

<details>
<summary>꼬리 문제. JIT 결과는 바이트코드로 저장될까?</summary>

아니다. 기계어다. 바이트코드는 javac나 kotlinc가 만든다(2편 3-07 꼬리).

</details>

</details>

### 6-12 [판단] AOT 컴파일을 쓰면 안 되는 서비스는?

<details>
<summary>답 보기</summary>

오래 돌며 최고 성능이 중요한 서버다. AOT 컴파일은 실행 전에 컴파일해서 워밍업을 없애지만, 런타임 프로파일로 최적화하지 못해 최고 성능이 낮을 수 있다.

PGO가 JIT의 강점이라면, 그 강점은 워밍업이라는 대가를 치르고 얻는다. 시작 시간과 초기 메모리가 중요한 짧은 작업(서버리스, CLI, 빠른 오토스케일)에서는 워밍업이 끝나기 전에 프로세스가 끝나니 AOT가 유리하다.

<details>
<summary>꼬리 문제. 그 사이를 메우는 방법은?</summary>

6-13부터 6-15까지의 Quarkus, Native Image, Leyden이다.

</details>

</details>

### 6-13 [판단] Quarkus는 무엇을 빌드 시점으로 옮기고, 그 대가는?

<details>
<summary>답 보기</summary>

Spring이 실행 시점에 하는 설정 해석, 리플렉션, 프록시 생성을 빌드 시점으로 옮긴다. 시작이 빨라지는 대신 빌드 시점에 결정할 수 있는 구성이어야 한다.

| 이름 | 무엇을 미리 하나 | 대가 |
| --- | --- | --- |
| Quarkus | Spring이 실행 시점에 하는 설정 해석, 리플렉션, 프록시 생성을 빌드 시점으로 옮긴다 | 빌드 시점에 결정할 수 있는 구성이어야 한다 |
| GraalVM Native Image | 닫힌 세계 가정으로 빌드 때 도달 가능한 코드만 네이티브로 컴파일한다 | 리플렉션, 동적 프록시, 동적 클래스 로딩은 설정 파일로 알려 줘야 한다 |
| Project Leyden | JVM 작업 일부를 미리 해 둔다 | OpenJDK 안에서 단계적으로 들어오는 중 |

<details>
<summary>꼬리 문제. 실행 중에 설정이 바뀌어야 하는 애플리케이션이라면?</summary>

빌드 시점에 결정할 수 없으니 이 방식과 맞지 않는다.

</details>

</details>

### 6-14 [정의] Native Image로 만든 실행 파일에서 리플렉션을 쓰려면?

<details>
<summary>답 보기</summary>

설정 파일로 미리 알려 줘야 한다. GraalVM Native Image는 닫힌 세계 가정으로 빌드 때 도달 가능한 코드만 네이티브로 컴파일하기 때문이다. 리플렉션, 동적 프록시, 동적 클래스 로딩은 빌드 때 보이지 않는다.

최고 성능은 2편 3-17에서 적은 대로 C2 JIT보다 낮을 수 있다.

<details>
<summary>꼬리 문제. 대신 얻는 것은?</summary>

빠른 시작과 적은 메모리다.

</details>

</details>

### 6-15 [정의] Project Leyden은 JDK 25까지 무엇을 들여왔을까?

<details>
<summary>답 보기</summary>

JDK 24의 AOT 클래스 로딩과 링킹(JEP 483), JDK 25의 AOT 명령줄 간소화(JEP 514)와 AOT 메서드 프로파일링(JEP 515)이다. Leyden은 JVM 작업 일부를 미리 해 두는 프로젝트이고, OpenJDK 안에서 단계적으로 들어오는 중이다.

Native Image와 달리 JVM 밖으로 나가지 않는다.

<details>
<summary>꼬리 문제. AOT 메서드 프로파일링은 6-08의 어느 약점을 겨냥할까?</summary>

JIT이 워밍업 동안 프로파일을 모아야 하는 비용이다. 실제 효과는 확인하지 못했다.

</details>

</details>

## 7장. 코드 아래의 CPU와 OS

### 7-01 [정의] CPU가 수십 배 빨라졌는데 왜 메모리 접근이 성능을 정할까?

<details>
<summary>답 보기</summary>

메모리 벽(memory wall) 때문이다. CPU 속도는 빠르게 올랐지만 메모리 접근 속도는 그만큼 오르지 않았다. 대략 L1은 수 ns 미만, DRAM은 약 100ns 수준이고, 캐시 미스 한 번에 CPU는 수백 사이클을 기다린다.

일반적인 수치이고 하드웨어마다 다르다. 코드의 연산량보다 데이터를 얼마나 캐시에서 찾느냐가 성능을 정한다. 한 번 틀렸던 항목이라 숫자로 적어 둔다.

<details>
<summary>꼬리 문제. 캐시 미스율은 무엇으로 잴까?</summary>

`perf stat -e cache-misses`다.

</details>

</details>

### 7-02 [메커니즘] 배열 순회와 LinkedList 순회는 왜 차이가 날까?

<details>
<summary>답 보기</summary>

출발점이 cache line이다. CPU 캐시는 메모리를 바이트가 아니라 cache line(보통 64바이트) 단위로 읽어 온다. 배열은 이웃 원소가 같은 라인으로 딸려 오고, LinkedList는 노드가 힙 여기저기 흩어져 있으면 노드마다 라인을 새로 읽는다.

캐시는 L1과 L2(코어 전용), L3(공유)로 계층을 이룬다. 라인 단위로 읽으니 연속 접근이 빠르다(공간 지역성).

<details>
<summary>꼬리 문제. 라인 단위로 읽는 게 늘 이득일까?</summary>

아니다. 7-04의 false sharing이 같은 단위에서 생긴다.

</details>

</details>

### 7-03 [정의] 코어 0이 Shared 상태의 라인에 쓰면 코어 1의 사본은 어떻게 될까?

<details>
<summary>답 보기</summary>

Invalid가 된다. MESI는 각 cache line을 Modified, Exclusive, Shared, Invalid 상태로 관리하는 캐시 일관성 프로토콜이다. 코어 1이 그 라인을 다시 읽으려면 새로 가져와야 한다.

상태 관리의 단위가 변수가 아니라 라인이다. 이 한 줄이 7-04로 이어진다.

<details>
<summary>꼬리 문제. 두 코어가 같은 라인을 번갈아 쓰면?</summary>

라인이 양쪽을 계속 오간다. 7-04 그림이 그 장면이다.

</details>

</details>

### 7-04 [메커니즘] 두 스레드가 각자 자기 카운터만 쓰는데 서로 느려진다. 왜일까?

<details>
<summary>답 보기</summary>

false sharing이다. 서로 다른 변수가 같은 cache line에 있으면, 코어들이 각자 자기 변수만 써도 라인 단위 무효화가 일어나 서로의 캐시를 계속 무효화한다. 논리적으로 공유하는 변수가 없어도 같은 라인에 있으면 공유가 생긴다. 스레드별 카운터 배열이 대표 사례다.

![코어 0과 코어 1은 각자 L1과 L2를 쓰고 L3와 메모리를 공유한다. 64바이트 cache line 하나에 카운터 x와 y가 함께 있다. 코어 0이 x를 쓰면 코어 1에 있던 같은 라인의 사본이 Invalid가 되고, 코어 1이 y를 쓰면 이번에는 코어 0의 사본이 Invalid가 된다. 두 코어가 번갈아 쓰는 동안 라인이 양쪽을 계속 오간다.](./false-sharing.svg)

막는 방법은 쓰기가 몰리는 변수를 패딩으로 다른 라인에 떼어 놓는 것이다. `@jdk.internal.vm.annotation.Contended`가 변수 앞뒤에 빈 공간을 넣는다. JDK 내부용이라 사용자 코드에서는 `-XX:-RestrictContended`가 필요하다. 로컬 값은 `RestrictContended=true`, `ContendedPaddingWidth=128`이다. 패딩 폭이 64가 아니라 128인 건 인접 라인 프리페치에 대비한 값으로 알려져 있지만 확인하지 못했다.

<details>
<summary>꼬리 문제. 패딩을 모든 필드에 붙이면 안 되는 이유는?</summary>

메모리를 더 쓴다. 쓰기가 많은 변수에만 붙이고, 효과는 패딩 전후 처리량을 JMH로 비교해 확인한다. 두 변수를 얼마나 떼어 놓아야 하는지는 [JVM 아래를 읽다](/books/under-the-jvm/01-false-sharing/)에서 따로 다룬다.

</details>

</details>

### 7-05 [정의] TLB와 TLAB은 무엇이 다를까?

<details>
<summary>답 보기</summary>

이름만 비슷하다. TLB(Translation Lookaside Buffer)는 가상 주소를 물리 주소로 바꾼 결과를 캐시하는 CPU 하드웨어다. TLAB은 JVM이 스레드별로 떼어 준 할당 버퍼다(2편 4-08).

둘을 섞어서 한 번 틀렸다. TLB 미스가 나면 페이지 테이블을 걸어 다녀야 해서 메모리 접근이 몇 번 더 생긴다. 7-01의 메모리 벽 위에 한 번 더 얹히는 비용이다.

<details>
<summary>꼬리 문제. 큰 힙에서 TLB 미스를 줄이려면?</summary>

Large Pages(`-XX:+UseLargePages`)를 쓴다.

</details>

</details>

### 7-06 [메커니즘] 같은 코드인데 정렬된 배열을 돌 때 더 빠르다. 왜일까?

<details>
<summary>답 보기</summary>

분기 예측이 잘 맞아서다. CPU는 분기 결과를 미리 예측해 다음 명령을 투기적으로 실행한다. 정렬된 데이터는 분기 패턴이 규칙적이다.

예측이 틀리면 파이프라인을 비우고 다시 시작해서 수십 사이클을 잃는다. 데이터 순서가 분기 패턴을 정하고, 분기 패턴이 예측 적중률을 정한다. `perf stat -e branch-misses`로 잰다.

<details>
<summary>꼬리 문제. 분기를 아예 없앨 수도 있을까?</summary>

C2가 `if`를 점프 없는 `csel` 명령으로 바꾸는 경우가 있다. [JVM 아래를 읽다](/books/under-the-jvm/02-alu/)에서 다룬다. 어떤 조건에서 그렇게 하는지는 확인하지 못했다.

</details>

</details>

### 7-07 [판단] x86에서 테스트를 통과한 동시성 코드는 ARM 서버에서도 안전할까?

<details>
<summary>답 보기</summary>

보장할 수 없다. 하드웨어 메모리 모델은 CPU마다 메모리 연산을 얼마나 재배치해도 되는지 정한 규칙이다. x86은 비교적 강하고(TSO), ARM은 더 약해서 재배치가 많다.

JMM을 지키는 코드(volatile, synchronized)는 JVM이 CPU별로 필요한 배리어를 넣어 주니 어디서나 안전하다. JMM을 어긴 코드는 x86에서 우연히 돌다가 Graviton이나 Apple Silicon 같은 ARM에서 깨질 수 있다. 약한 메모리 모델에서만 드러나는 재배치는 x86 테스트로 못 잡는다.

<details>
<summary>꼬리 문제. JMM이 명세로 있는 이유는?</summary>

이 차이를 덮으려고 있다. 자바 코드는 CPU의 규칙이 아니라 JMM만 지키면 된다(2편 3-10).

</details>

</details>

### 7-08 [정의] 코어 1개에서 스레드 10개가 돈다. 누가 차례를 정할까?

<details>
<summary>답 보기</summary>

OS 스케줄러다. 실행 가능한 스레드를 실행 큐에 두고 시간 조각(time slice)을 나눠 준다. 스레드 수가 코어 수보다 훨씬 많으면 실행 큐에서 기다리는 시간과 전환 횟수가 는다.

`vmstat`의 `r`(실행 큐 길이)을 코어 수와 비교해 본다.

<details>
<summary>꼬리 문제. 시간 조각을 나눠 주는 방식은 7-16의 어느 쪽을 만들까?</summary>

concurrent다.

</details>

</details>

### 7-09 [메커니즘] 컨텍스트 스위치의 진짜 비용은 레지스터 저장일까?

<details>
<summary>답 보기</summary>

그건 직접 비용일 뿐이다. 레지스터 저장과 복원, 커널 모드 전환이 직접 비용이고, 더 큰 건 간접 비용이다. 새로 올라온 스레드는 자기 데이터가 캐시에 없어서 한동안 캐시 미스가 연달아 나고, 식어 버린 캐시와 TLB를 다시 데워야 한다.

한 번 틀렸던 항목이다. 7-01의 메모리 벽이 전환마다 되풀이되는 셈이다. `vmstat 1`의 `cs`(초당 컨텍스트 스위치)와 `sy`를 같이 본다.

<details>
<summary>꼬리 문제. 자발적 전환과 비자발적 전환은 무엇이 다를까?</summary>

`pidstat -w`로 스레드별로 나눠 볼 수 있다. 스레드가 I/O 같은 이유로 스스로 CPU를 내놓은 경우와, 시간 조각을 다 써서 스케줄러가 뺏은 경우로 이해하고 있다.

</details>

</details>

### 7-10 [정의] 파일을 1바이트씩 읽으면 왜 느릴까?

<details>
<summary>답 보기</summary>

읽을 때마다 시스템 콜이기 때문이다. 시스템 콜은 사용자 모드에서 커널 모드로 들어가 커널 기능을 부르는 일이고, 모드 전환과 상태 저장, 보안 검사가 필요해서 비싸다. 파일과 소켓 I/O는 모두 시스템 콜을 거친다.

작은 I/O를 자주 하면 전환 비용이 쌓이니 버퍼링으로 횟수를 줄인다. `strace -c -p <pid>`로 시스템 콜 횟수와 시간을 집계한다.

<details>
<summary>꼬리 문제. 시스템 콜이 많으면 vmstat의 어느 칼럼이 오를까?</summary>

`sy`다(7-13).

</details>

</details>

### 7-11 [메커니즘] read()를 부른 스레드는 데이터가 올 때까지 무엇을 할까?

<details>
<summary>답 보기</summary>

잔다. blocking I/O는 `read()` 시스템 콜을 한 스레드를, 데이터가 올 때까지 커널이 대기 큐에 넣어 재우는(sleep) 방식이다. 데이터가 도착하면 커널이 깨운다.

![스레드가 read() 시스템 콜로 커널에 들어가면, 데이터가 없을 때 커널이 스레드를 대기 큐에 넣고 재운다. 자는 동안 CPU는 쓰지 않지만 스레드와 스택 메모리는 그대로 잡혀 있다. 데이터가 도착하면 커널이 스레드를 깨워 실행 큐로 옮기고, read()가 반환된다.](./blocking-io.svg)

자는 동안 CPU는 쓰지 않지만 스레드와 스택 메모리는 계속 잡혀 있다. I/O 대기가 많은 서버가 스레드를 코어 수보다 훨씬 많이 두는 건 이 때문이고, 2편 3-12의 가상 스레드가 이 대기 구간에서 캐리어를 내려놓는 이유이기도 하다. 한 번 틀렸던 항목이다.

<details>
<summary>꼬리 문제. 스레드 덤프에서 소켓 read 중인 스레드는 RUNNABLE로 보인다. 잔다면서 왜일까?</summary>

JVM의 RUNNABLE은 JVM 안에서 막힌 데가 없다는 뜻이고, 커널 안에서 자는 건 따로 구분하지 않는다. `Thread.State` 문서의 RUNNABLE 설명과 OS 쪽 스레드 상태를 나란히 놓는 얘기는 [JVM 아래를 읽다](/books/under-the-jvm/03-blocking-io/)에서 다룬다.

</details>

</details>

### 7-12 [증명] 소켓 read()에서 자는 스레드가 수천 개면 vmstat의 b 칼럼에 잡힐까?

<details>
<summary>답 보기</summary>

잡히지 않아야 한다. 이 글의 이전 판에는 `vmstat`의 `b`와 `wa`로 blocking 상태를 본다고 적었는데, 소켓 대기에는 맞지 않는다. 근거는 매뉴얼과 커널 소스에 있다.

`vmstat` 매뉴얼은 `b`를 "I/O가 끝나기를 기다리며 막힌 프로세스 수"라고 쓰고, 이 값은 `/proc/stat`의 `procs_blocked`다. 커널은 여기에 `nr_iowait()`를 찍는데, 디스크 I/O처럼 `io_schedule`로 iowait 표시를 하고 `D`(`TASK_UNINTERRUPTIBLE`)로 잠든 태스크가 그 대상이다. 소켓 `read`는 `S`(`TASK_INTERRUPTIBLE`)로 자고 이 표시를 하지 않으니, 소켓에서 자는 스레드가 몇 개든 `b`에는 더해지지 않는다. 소켓 `read()`가 커널에서 자는 경로는 [JVM 아래를 읽다 3편](/books/under-the-jvm/03-blocking-io/)에서 이어서 다룬다. 소켓 대기는 `/proc/<pid>/task/<tid>/status`의 `State: S`와 `wchan`의 `wait_woken`으로 찾는다. 스레드 덤프에서는 `RUNNABLE` 상태인데 소켓 read에 머문 스레드가 이 경우다.

`vmstat 1`은 CPU, 메모리, 스왑, I/O, 컨텍스트 스위치를 1초 단위로 보여 준다. 칼럼은 `r`(실행 대기), `b`(블록), `swpd`, `si`, `so`(스왑), `bi`, `bo`(블록 I/O), `in`(인터럽트), `cs`(컨텍스트 스위치), `us`, `sy`, `id`, `wa`, `st`(CPU 비율)다.

<details>
<summary>꼬리 문제. 그럼 b와 wa는 언제 오를까?</summary>

디스크 I/O를 기다리는 태스크가 많을 때다. 스레드가 많으면 `r`과 `cs`가, 시스템 콜과 전환이 많으면 `sy`가 오른다.

</details>

</details>

### 7-13 [증명] vmstat에서 us와 sy 가운데 어느 쪽이 높은지에 따라 무엇을 의심할까?

<details>
<summary>답 보기</summary>

`us`가 높으면 애플리케이션 코드나 GC가 CPU를 쓰는 중이고, `sy`가 높으면 시스템 콜, 컨텍스트 스위치, 락 경합 같은 커널 쪽 비용이다.

| 보이는 값 | 뜻 |
| --- | --- |
| `r`이 코어 수보다 계속 큼 | CPU 포화 |
| `si`, `so`가 0보다 큼 | 스왑 발생, 자바에는 치명적 |
| `us`가 높음 | 애플리케이션 코드나 GC가 CPU를 씀 |
| `sy`가 높음 | 시스템 콜, 컨텍스트 스위치, 락 경합 같은 커널 쪽 비용 |
| `st`가 높음 | 클라우드의 이웃이 CPU를 가져감 |

`sy`는 책이 10% 이상 지속되면 커널 쪽 비용을 의심하라는 방향으로 설명한다. [1편](/books/keyword-study/01-performance/) 1-04의 "CPU 100%는 좋은 신호일까?"는 이 표까지 와서야 다 풀린다.

<details>
<summary>꼬리 문제. us가 높으면 무엇부터 확인할까?</summary>

GC 로그로 GC 비중부터 본다.

</details>

</details>

### 7-14 [메커니즘] CPU limit이 걸린 컨테이너에서 GC가 돈 뒤에 애플리케이션이 느려진다. 왜일까?

<details>
<summary>답 보기</summary>

GC 스레드가 할당량을 써 버려서 애플리케이션이 throttling을 당할 수 있다. GC가 길어지는 게 아니라 GC 뒤의 애플리케이션이 CPU를 못 받는 모양으로 나타난다.

OS 입장에서 GC 스레드는 CPU를 쓰는 평범한 스레드다. `us`에 섞여 보이고, STW 동안에는 애플리케이션 처리량이 0이 된다. 1편 1-12에서 미뤄 둔 질문이 이것이다.

<details>
<summary>꼬리 문제. 어떻게 확인할까?</summary>

GC 로그의 멈춤 시각과 `vmstat`, cgroup throttling 지표(`nr_throttled`)를 같은 시간축에 맞춰 본다.

</details>

</details>

### 7-15 [판단] Mechanical Sympathy를 위해 모든 코드를 하드웨어에 맞춰 짜야 할까?

<details>
<summary>답 보기</summary>

아니다. 측정으로 필요가 증명된 곳에만 쓴다. Mechanical Sympathy는 하드웨어가 어떻게 동작하는지 이해하고 그 특성에 맞춰 코드를 짜는 태도다. 캐시 친화적인 자료구조, false sharing 회피, 분기 예측에 맞춘 코드가 예다.

필요가 증명되지 않은 곳에 쓰면 1편 2-13의 안티패턴, 측정하지 않은 문제를 고치는 일이 된다. 7-04의 패딩처럼 메모리를 더 쓰는 대가도 있다.

<details>
<summary>꼬리 문제. 하드웨어를 알아야 하는 이유를 한 줄로 말하면?</summary>

메모리 벽과 캐시 미스가 실제 비용이고, 코어 수가 병렬화 판단의 근거가 되기 때문이다. 한 번 틀렸던 질문이다.

</details>

</details>

### 7-16 [정의] 코어 1개에서 parallel이 가능할까? concurrent는?

<details>
<summary>답 보기</summary>

concurrent만 가능하다. Parallel은 여러 작업이 같은 순간에 실제로 동시에 실행되는 것이고, 코어가 2개 이상 있어야 한다. Concurrent는 여러 작업이 번갈아 진행되면서 같은 기간에 함께 진행 중인 것이다.

한 번 틀렸던 구분이다. 7-08의 스케줄러가 시간 조각을 나눠 주는 게 concurrent를 만드는 방법이다. 2편 4-03의 GC 용어에도 같은 구분이 있었다. Parallel GC는 여러 스레드로 나눠 수집하지만 STW이고, concurrent 단계는 애플리케이션과 같이 돈다.

<details>
<summary>꼬리 문제. 코어가 늘면 concurrent 작업도 빨라질까?</summary>

서로 독립적인 부분만 parallel로 바뀐다. 1편 1-06의 암달 법칙이 그 상한이다.

</details>

</details>

### 7-17 [판단] 스레드 수십 개가 카운터 하나를 올린다. AtomicInteger와 LongAdder 가운데 무엇을 쓸까?

<details>
<summary>답 보기</summary>

경합이 심하면 `LongAdder`다. `AtomicInteger`는 락이 아니라 하드웨어의 원자 명령 CAS(compare-and-swap)를 쓴다. "현재 값이 기대값과 같으면 새 값으로 바꾼다"를 원자적으로 하고, 실패하면 다시 읽어 재시도한다.

스레드가 잠들지 않으니 컨텍스트 스위치 비용이 없다. 대신 경합이 심하면 재시도가 늘고, 모든 스레드가 같은 변수 하나, 곧 같은 cache line 하나를 두고 다툰다. `LongAdder`는 값을 셀 여러 개에 나눠 쌓고, 셀마다 `@Contended`가 붙어 있다. `AtomicInteger`가 락이 아니라는 점은 한 번 틀렸던 자리다.

<details>
<summary>꼬리 문제. CAS의 ABA 문제는 무엇일까?</summary>

값이 A에서 B로 바뀌었다가 다시 A로 돌아오면, CAS는 값만 비교하니 그 사이의 변경을 알아채지 못한다는 문제로 이해하고 있다. 자바에서 이걸 어떻게 다루는지는 아직 정리하지 않았다.

</details>

</details>

### 7-18 [정의] 바이트코드 iadd는 ALU가 바로 실행할까?

<details>
<summary>답 보기</summary>

아니다. `iadd`나 `iand`는 아직 JVM의 명령이고, ALU가 받는 건 JIT이 만든 기계어다. 자바 한 줄과 ALU 연산 사이에는 6장의 JIT이 있다.

ALU는 산술(덧셈, 뺄셈, 곱셈), 논리(AND, OR, XOR, NOT), 시프트, 비교 연산을 하는 CPU 내부 연산 장치다. 한 번 틀렸던 정의다. 자바 메서드 하나가 어떤 기계어가 되는지는 [JVM 아래를 읽다](/books/under-the-jvm/02-alu/)에서 다룬다.

<details>
<summary>꼬리 문제. CAS도 ALU 연산일까?</summary>

compare가 비교 연산이지만, 메모리의 값을 원자적으로 비교하고 바꾸는 명령이라 ALU만으로 끝나는 일은 아니다. 여기까지는 확인하지 않았다.

</details>

</details>

### 7-19 [정의] 하드웨어만 바꾸면 빨라지던 시절은 왜 끝났을까?

<details>
<summary>답 보기</summary>

단일 코어 클럭이 정체됐기 때문이다. 무어의 법칙은 칩의 트랜지스터 수가 약 2년마다 2배가 된다는 관찰인데, 늘어난 트랜지스터는 이제 코어 수와 캐시로 쓰인다.

성능은 병렬화와 캐시 효율이 가른다. 병렬화에는 1편 1-06의 암달 법칙이 상한을 걸고, 캐시 효율에는 7-02의 cache line과 7-04의 false sharing이 걸린다. 한 번 틀렸던 항목이다.

<details>
<summary>꼬리 문제. 1장의 암달 법칙과 7장의 무어의 법칙을 나란히 놓으면 무엇이 남을까?</summary>

순차 구간을 줄이는 일이다. 코어를 늘려도 상한이 있는데, 이제는 코어가 늘어나는 방향으로만 빨라지기 때문이다.

</details>

</details>

### 7-20 [증명] "한".getBytes(UTF_8).length와 "😀".length()는 각각 얼마일까?

<details>
<summary>답 보기</summary>

3과 2다. 책에는 없지만 문자열 처리를 보다 같이 정리한 책 밖 문항이고, 한 번 틀렸던 항목이다.

```java
"한".getBytes(StandardCharsets.UTF_8).length  // 3
"😀".length()                                  // 2, UTF-16 서로게이트 쌍
```

UTF-8은 문자당 1~4바이트 가변 길이 인코딩이고, 첫 바이트의 비트 패턴으로 길이를 알 수 있다. 이어지는 바이트는 `10xxxxxx`다.

| 첫 바이트 패턴 | 길이 |
| --- | --- |
| `0xxxxxxx` | 1바이트 |
| `110xxxxx` | 2바이트 |
| `1110xxxx` | 3바이트 |
| `11110xxx` | 4바이트 |

자바 String은 내부적으로 UTF-16이었고, Java 9부터는 Latin-1로 표현할 수 있으면 문자당 1바이트로 저장한다(Compact Strings, JEP 254). 이모지의 `length()`가 2인 건 기본 다국어 평면 밖의 문자를 서로게이트 쌍, 곧 `char` 두 개로 표현하기 때문이다.

<details>
<summary>꼬리 문제. MySQL의 utf8 칼럼에 이모지를 넣으면?</summary>

못 담는다. MySQL의 옛 `utf8`은 최대 3바이트라 이모지(4바이트)를 못 담는다. `utf8mb4`가 진짜 UTF-8이다.

</details>

</details>

---

7장까지는 JVM 한 개와 그 아래 하드웨어였다. 8장은 JVM 여러 개가 컨테이너에 실려 클라우드에서 도는 쪽으로 넘어간다. [4편](/books/keyword-study/04-cloud-stack/)에서 이어 푼다.

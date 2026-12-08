---
title: "키워드 학습 2편: JVM과 GC"
description: "요청 DTO와 싱글톤 빈 가운데 어느 쪽이 언제 Old로 갈까? 『Optimizing Cloud Native Java』 3장부터 5장까지의 키워드 50개를 문제로 풀고, 접힌 답을 로컬 JVM 플래그로 확인하는 문제집."
date: 2026-11-11
update: 2026-12-08
tags:
  - 독서
  - JVM
  - GC

---

"많이 읽힌 객체가 Old로 간다." 3장부터 5장까지 공부하며 이 답을 두 번 했고, 두 번 다 틀렸다. 승격은 참조 횟수가 아니라 GC를 몇 번 살아남았느냐로 정해진다.

3장 JVM 개요, 4장 GC 기초, 5장 고급 GC의 키워드 50개를 문제로 묶었다. 질문만 보고 먼저 답해 본 뒤 접힌 답을 연다. "로컬 값"은 Temurin 25.0.4.1을 macOS aarch64(12코어)에서 `java -XX:+PrintFlagsFinal -version`으로 출력했을 때의 기본값이다.

## 3장. JVM은 클래스를 어떻게 읽고 실행할까

### 3-01 [메커니즘] 개발 PC에서는 되는데 운영에서 ClassNotFoundException이 난다. 무엇부터 의심할까?

<details>
<summary>답 보기</summary>

빌드 산출물과 운영 classpath가 다르다. 클래스로더는 Bootstrap, Platform(자바 9 이전에는 Extension), Application 순서로 이어지고, 요청을 받으면 먼저 부모에게 넘겨 부모가 못 찾을 때만 자기가 찾는다. 셋 다 못 찾으면 `ClassNotFoundException`이다.

이 문제에서 순서와 Platform이라는 이름, classpath 의심까지는 맞혔다. 빠뜨린 건 요청이 부모 쪽으로 먼저 흐른다는 방향과, 그걸 눈으로 확인할 명령이었다. `-Xlog:class+load=info`(또는 `-verbose:class`)를 켜면 클래스마다 어느 jar에서 읽었는지 한 줄씩 찍힌다.

```text
[class,load] com.foo.Bar source: file:/app/lib/foo.jar
```

<details>
<summary>꼬리 문제. 부모 위임은 무엇을 막아 줄까?</summary>

애플리케이션이 `java.lang.String` 같은 핵심 클래스를 바꿔치기하는 일이다. 요청이 Bootstrap까지 먼저 올라가니, 같은 이름의 클래스를 classpath에 넣어도 핵심 클래스가 먼저 잡힌다.

</details>

</details>

### 3-02 [메커니즘] 로그에 NoClassDefFoundError만 반복된다. 원인은 어디서 찾을까?

<details>
<summary>답 보기</summary>

로그를 위로 올려 최초의 `ExceptionInInitializerError`부터 찾는다. static 초기화 블록이 예외를 던지면 처음에는 `ExceptionInInitializerError`가 나고, 그 뒤로 같은 클래스에 접근할 때마다 `NoClassDefFoundError`(NCDFE)가 난다.

`ClassNotFoundException`(CNFE)은 `Class.forName`처럼 이름으로 클래스를 동적으로 찾다가 못 찾은 경우다. NCDFE는 컴파일 때 있던 클래스를 실행 중 링크하다가 못 쓰게 된 경우다. 이 시점 구분은 맞혔는데, 왜 하나는 Exception이고 하나는 Error인지는 그때 답하지 못했다.

<details>
<summary>꼬리 문제. 왜 CNFE는 Exception이고 NCDFE는 Error일까?</summary>

CNFE는 코드가 예상하고 잡을 수 있는 실패다. NCDFE는 컴파일 때 있던 클래스가 실행 중에 없는, 환경이 깨진 상태로 보고 Error로 던진다.

</details>

</details>

### 3-03 [증명] javap -v 출력에 `#7 = Methodref #8.#9`라는 줄이 있다. #7은 무엇을 가리킬까?

<details>
<summary>답 보기</summary>

상수 풀의 7번 항목이다. 상수 풀(constant pool)은 클래스 파일 안의 상수 테이블로, 문자열 리터럴과 클래스, 메서드, 필드 참조를 번호(`#n`)로 담는다. 바이트코드는 이름 대신 `ldc #13` 같은 번호로 가리킨다. 번호표는 `javap -v` 출력의 `Constant pool:` 섹션에 있다.

이름을 반복해 쓰지 않으니 클래스 파일이 작아진다. 대신 실행 중에 심볼 참조를 실제 주소로 바꾸는 단계가 필요하고, 그게 resolution이다. 공부하면서 `javap -v` 출력 하나를 받아 `#23`에서 `#24`, `#25`를 거쳐 `#26`~`#28`까지 번호를 따라가는 문제를 풀었다. Hello World 한 줄로 같은 길을 따라간 과정은 [상수 풀 글](/backend/java/constant-pool/)에 있다.

<details>
<summary>꼬리 문제. 그 끝에 나온 `(II)I`는 무슨 뜻일까?</summary>

int 2개를 받고 int를 반환한다는 뜻이다. 이 표기를 메서드 디스크립터라고 부른다. 바로 읽지 못하고 두 번 막힌 끝에 풀었고, 이름도 그때 처음 들었다.

</details>

</details>

### 3-04 [판단] 소스를 보면 되는데 javap -v를 따로 열어야 하는 때는 언제일까?

<details>
<summary>답 보기</summary>

빌드 산출물로 "실제로 어떻게 컴파일됐나"를 봐야 할 때다. 소스만으로는 Kotlin의 숨은 할당, 람다가 invokedynamic으로 바뀌었는지, 클래스 파일 버전이 보이지 않는다.

```bash
javap -v -p build/classes/kotlin/main/.../Foo.class
```

클래스 파일 버전은 major version으로 찍히고, 69가 Java 25다. 버린 대안은 디컴파일러로 소스처럼 복원해 보기다. 사람이 읽기는 편해도 실제 명령과 상수 풀 번호가 사라진다.

<details>
<summary>꼬리 문제. 실행 중인 운영 서버의 클래스도 javap로 볼 수 있을까?</summary>

javap는 클래스 파일을 읽는 도구다. 운영 서버와 같은 jar를 받아 열어 본다. 실행 중인 프로세스에서 직접 뽑는 방법은 확인하지 못했다.

</details>

</details>

### 3-05 [정의] `a + b`를 컴파일하면 바이트코드에 레지스터가 하나도 안 나온다. 왜일까?

<details>
<summary>답 보기</summary>

JVM이 스택 기반 머신이라서다. `a + b`는 `iload_1`, `iload_2`, `iadd`가 된다. 바이트코드 명령은 레지스터가 아니라 피연산자 스택에 값을 넣고 꺼내며 계산한다.

레지스터 개수를 가정하지 않으니 어떤 CPU에서도 같은 바이트코드가 돈다. 실제 레지스터 배정은 JIT이 맡는다. 피연산자 스택에 값이 쌓이는 모습은 [3장 글](/books/optimizing-java/chapter-03-jvm/)의 그림으로 정리해 뒀다.

<details>
<summary>꼬리 문제. 이 설계의 대가는?</summary>

속도다. 명령마다 해석 비용이 든다. 3-06, 3-07이 그 비용을 어떻게 메우는지다.

</details>

</details>

### 3-06 [정의] 바이트코드 인터프리터는 명령을 어떻게 실행할까?

<details>
<summary>답 보기</summary>

명령을 한 개씩 읽어 수행하는 루프다. 책은 `while` 안의 `switch`로 설명한다. 루프를 한 번 돌 때마다 명령을 하나 읽고, 그 명령에 맞는 `case`로 간다. HotSpot은 템플릿 인터프리터를 쓴다.

시작이 빠르고 컴파일 비용이 없지만, 명령마다 해석 비용이 들어 느리다. 인터프리터만 쓰면 얼마나 느린지는 `-Xint`로 인터프리터만 쓰게 하고 실행 시간을 비교해 볼 수 있다.

<details>
<summary>꼬리 문제. 인터프리터를 아예 없애면 안 될까?</summary>

시작이 느려진다. 실행 전에 전부 컴파일해야 하기 때문이다. 이 선택이 AOT이고, 6-12에서 비교한다.

</details>

</details>

### 3-07 [정의] HotSpot이라는 이름은 어디서 왔을까?

<details>
<summary>답 보기</summary>

자주 실행되는 코드, 핫스팟에서 왔다. HotSpot은 전부 미리 컴파일하는 대신 실행 중 프로파일을 모아, 뜨거운 부분에만 비싼 최적화를 써서 기계어로 컴파일한다.

나머지 코드는 인터프리터로 돈다. 어느 코드가 뜨거운지는 호출 횟수와 루프 반복 횟수 카운터로 판단한다. 기준 값은 [3편](/books/keyword-study/03-jit-hardware/)의 6-04에서 플래그로 확인한다.

<details>
<summary>꼬리 문제. JIT은 자주 쓰는 메서드를 바이트코드로 바꿔 캐싱하는 기술일까?</summary>

아니다. 내가 처음 적은 정의가 이것이었는데 방향부터 틀렸다. 바이트코드는 이미 javac나 kotlinc가 만들어 둔 것이고, JIT은 그 바이트코드를 기계어로 바꾼다. 결과는 Code Cache(6-11)에 둔다.

</details>

</details>

### 3-08 [메커니즘] JIT은 무엇을 단위로 컴파일하고, 무엇을 근거로 최적화할까?

<details>
<summary>답 보기</summary>

메서드 단위로 컴파일한다. 오래 도는 루프는 OSR(On-Stack Replacement)로 실행 중에 교체하고, `-XX:+PrintCompilation` 출력에서 `%` 표시가 OSR 컴파일이다.

근거는 워밍업 동안 쌓인 카운터다. 인터프리터와 C1이 메서드별 MethodData에 기록한다. 호출 지점마다 실제로 들어온 receiver 클래스(최대 2개, 로컬 값 `TypeProfileWidth=2`), 분기마다 taken과 not-taken 횟수, null이 온 적이 있는지. C2는 이 카운터로 "여기엔 항상 이 클래스만 온다"고 가정해 인라이닝하고, 한 번도 안 탄 분기는 아예 컴파일하지 않는다.

<details>
<summary>꼬리 문제. 루프 하나만 도는 main은 딱 한 번 호출된다. 언제 컴파일될까?</summary>

3장에서는 답하지 못했다. [3편](/books/keyword-study/03-jit-hardware/)의 6-01, 6-02에서 `PrintCompilation` 출력 예시로 푼다.

</details>

</details>

### 3-09 [메커니즘] 컨테이너 mem_limit 1400m, 힙이 그 70%다. 남은 420m에는 무엇이 들어갈까?

<details>
<summary>답 보기</summary>

메타스페이스, 코드 캐시, 스레드 스택, GC 자료구조가 모두 들어간다. JVM 메모리는 힙(객체, 모든 스레드 공유), 스레드별 스택(프레임, 지역 변수), 메타스페이스(클래스 메타데이터, 네이티브 메모리)로 나뉘고, 코드 캐시와 다이렉트 버퍼도 힙 밖 메모리다.

![컨테이너 한도 1400m 가운데 힙이 70%인 980m를 쓰고, 남은 420m에 메타스페이스, 코드 캐시, 200개가 넘는 스레드 스택, GC 자료구조가 들어간다.](./container-memory.svg)

한 커머스 서비스의 운영 설정이다. 힙 980m를 빼고 남은 420m에 200개가 넘는 스레드 스택까지 들어가야 한다. 영역별 크기는 `-XX:NativeMemoryTracking=summary`를 켠 상태에서 `jcmd <pid> VM.native_memory summary`로 본다. 한 번 틀렸던 구분이라 숫자로 붙여 둔다.

<details>
<summary>꼬리 문제. GC는 힙만 정리할까?</summary>

주 대상은 힙이다. 메타스페이스에는 조건이 붙는다. 클래스 로더가 수거되면 그 로더가 올린 클래스가 언로드되면서 메타스페이스가 줄어든다.

</details>

</details>

### 3-10 [정의] `count++`에 volatile을 붙이면 스레드 안전해질까?

<details>
<summary>답 보기</summary>

아니다. volatile은 가시성과 순서만 보장한다. `count++` 같은 읽고 쓰는 연산은 volatile이어도 원자적이지 않다.

JMM(Java Memory Model)은 멀티스레드에서 한 스레드의 쓰기가 다른 스레드에 언제 보이는지를 happens-before 규칙으로 정한 명세다. CPU와 컴파일러는 성능을 위해 명령을 재배치하고 값을 캐시에 둔다. 규칙이 없으면 한 스레드가 쓴 값을 다른 스레드가 못 보거나 순서가 뒤바뀐 채로 본다. JMM은 volatile, synchronized, final 같은 규칙으로 "이 경우엔 반드시 보인다"를 보장한다.

<details>
<summary>꼬리 문제. 재배치는 직접 볼 수 있을까?</summary>

jcstress로 관찰할 수 있다. CPU마다 재배치 허용 범위가 다르다는 하드웨어 쪽 사정은 [3편](/books/keyword-study/03-jit-hardware/)의 7-07에 있다.

</details>

</details>

### 3-11 [증명] 스레드를 1만 개 만들면 위 420m가 버틸까?

<details>
<summary>답 보기</summary>

버티지 못한다. 자바의 플랫폼 스레드는 OS 스레드와 1:1로 대응하고, 스레드마다 스택을 따로 잡는다. 스케줄링은 OS가 한다.

스택 크기는 로컬 값으로 `ThreadStackSize=2048`(KB, macOS aarch64)이다. Linux x64 기본값은 1MB로 알려져 있지만 확인하지 못했다. 스레드 하나가 스택을 예약하니, 수만 개를 만들기 어려운 이유가 이 예약이다.

<details>
<summary>꼬리 문제. 이 제약을 바꾸는 기술은?</summary>

가상 스레드다(3-12).

</details>

</details>

### 3-12 [판단] 가상 스레드로 바꾸면 Hikari 풀 10개짜리 서비스의 DB 처리량도 늘어날까?

<details>
<summary>답 보기</summary>

늘지 않는다. 스레드 수 제한이 사라지면 하위 자원이 새 병목이 된다. [1편](/books/keyword-study/01-performance/) 1-03의 용량 식대로 스레드가 몇 개든 DB 구간의 상한은 여전히 커넥션 10개다.

가상 스레드(virtual thread)는 JVM이 스케줄하는 가벼운 스레드다. 적은 수의 캐리어(플랫폼) 스레드 위에 올라탔다 내렸다 하고, 블로킹 I/O를 만나면 캐리어에서 내려와 캐리어를 다른 가상 스레드에 넘긴다. JDK 21(JEP 444)에서 정식 기능이 됐고, JDK 24(JEP 491)에서 synchronized 안에서 캐리어에 고정되는(pinning) 문제가 해결됐다. 고정 여부는 JFR의 `jdk.VirtualThreadPinned` 이벤트로 본다. CPU 바운드 작업은 빨라지지 않는다. 기다리는 시간을 줄이는 게 아니라 기다리는 동안 캐리어를 놓아주는 기술이다.

<details>
<summary>꼬리 문제. 캐리어에서 내려오는 지점은 코드 어디에 있을까?</summary>

소켓을 읽기 전에 가상 스레드인지 확인하는 분기다. JDK 25의 `NioSocketImpl` 소스로 확인한 과정은 [JVM 아래를 읽다](/books/under-the-jvm/03-blocking-io/)에 있다.

</details>

</details>

### 3-13 [증명] jstat -gcutil <pid> 1000을 치면 무엇이 찍힐까?

<details>
<summary>답 보기</summary>

1초마다 S0, S1, E, O, M 사용률(%)과 YGC, FGC 횟수다. 4장의 Eden과 Survivor가 이 칼럼들이다. jstat은 GC와 클래스 로딩 통계를 주기적으로 찍는 명령줄 도구다.

JMX는 JVM 내부 지표를 MBean으로 노출하는 표준이고, VisualVM은 그걸 보여 주는 GUI다. 셋 다 JVM이 이미 내놓은 지표를 읽는다.

<details>
<summary>꼬리 문제. 지표를 새로 만들어야 한다면?</summary>

Java Agent다(3-14).

</details>

</details>

### 3-14 [메커니즘] Datadog 같은 APM은 코드 한 줄 안 고치고 어떻게 메서드 시간을 잴까?

<details>
<summary>답 보기</summary>

Java Agent다. `-javaagent`로 붙으면 `main`보다 먼저 `premain`을 실행하고, `ClassFileTransformer`로 클래스가 로드될 때 바이트코드를 고쳐 계측 코드를 넣는다. Attach API를 쓰면 이미 돌고 있는 JVM에도 `agentmain`으로 붙을 수 있다.

한 번 틀렸던 항목이다. jstat이나 JMX가 JVM이 내놓은 지표를 읽는다면, 에이전트는 클래스 로딩 시점에 끼어들어 지표를 새로 만든다. 그만큼 클래스 로딩 시간과 메모리를 늘린다.

<details>
<summary>꼬리 문제. 에이전트가 붙어 있는지 확인하고, 시작 시간을 잴 때 무엇을 조심할까?</summary>

`jcmd <pid> VM.flags`나 시작 로그에서 `-javaagent`를 찾는다. 시작 시간을 잴 때는 에이전트 비용을 함께 반영한다.

</details>

</details>

### 3-15 [판단] Oracle JDK와 Temurin은 같은 JVM일까? 수집기를 고를 때 상관이 있을까?

<details>
<summary>답 보기</summary>

같은 OpenJDK 소스에서 빌드한다. 차이는 라이선스와 지원 정책이다. Temurin, Corretto 같은 배포판도 같은 소스를 빌드해서 TCK 인증을 받는다.

다만 일부 기능은 배포판마다 포함 여부가 다르다. Oracle 빌드에는 Shenandoah가 없다. 수집기를 고를 때 배포판도 같이 봐야 한다. 배포판은 `java -version`의 vendor 문자열로 확인한다.

```text
openjdk version "25.0.4.1" 2026-08-18 LTS
```

<details>
<summary>꼬리 문제. "256번 실행하면 Temurin이 캐싱한다"는 말은 어디가 틀렸을까?</summary>

내가 했던 말이다. 컴파일하는 주체는 배포판이 아니라 그 안의 HotSpot C1과 C2다. 256이라는 숫자도 JIT 임계값과 관계가 없다. 6-04에서 실제 값을 본다.

</details>

</details>

### 3-16 [정의] 운영 JDK를 고를 때 버전 번호는 어떤 기준으로 고를까?

<details>
<summary>답 보기</summary>

보통 LTS를 쓴다. 자바는 6개월마다 기능 릴리스가 나오고, 그중 2년마다 LTS가 나온다(8, 11, 17, 21, 25). 앞의 커머스 서비스도 JDK 25 LTS다.

로컬 JDK도 `java -version`에 LTS가 찍힌다(3-15).

<details>
<summary>꼬리 문제. 3-04의 major version 69는 어느 JDK일까?</summary>

Java 25다.

</details>

</details>

### 3-17 [판단] GraalVM Native Image는 어떤 서비스에 쓰면 안 될까?

<details>
<summary>답 보기</summary>

최고 성능이 중요하고 오래 도는 서버, 리플렉션과 동적 프록시를 많이 쓰는 서비스다. Native Image는 닫힌 세계(closed world)를 가정하고 빌드 시점에 도달 가능한 코드만 컴파일한다. 시작이 빠르고 메모리를 적게 쓰는 대신, 리플렉션과 동적 프록시는 설정이 필요하고 최고 성능(peak)은 C2 JIT보다 낮을 수 있다.

GraalVM은 자바로 작성된 Graal JIT 컴파일러와, 자바 앱을 네이티브 실행 파일로 만드는 Native Image를 포함한 JDK 배포판이다.

<details>
<summary>꼬리 문제. 짧게 뜨고 끝나는 작업이라면?</summary>

Native Image나 AOT 쪽이 유리하다. 6-12에서 JIT과 비교한다.

</details>

</details>

### 3-18 [메커니즘] JNI로 네이티브 함수를 부르면 호출 비용 말고 무엇을 잃을까?

<details>
<summary>답 보기</summary>

인라이닝이다. JIT은 네이티브 코드 안을 인라이닝하지 못하고, 인라이닝이 막히면 그 뒤에 따라오는 최적화도 같이 막힌다. 스레드 상태 전환과 인자 변환 비용은 그 위에 붙는다.

6-10에서 인라이닝이 다른 최적화의 범위를 넓힌다고 적는데, JNI 경계는 그 범위가 끊기는 자리다.

<details>
<summary>꼬리 문제. 대안은?</summary>

JDK 22에서 정식 기능이 된 FFM API(Foreign Function & Memory)다.

</details>

</details>

## 4장. GC는 무엇을 언제 치울까

### 4-01 [메커니즘] static 컬렉션에 넣기만 하고 안 쓰는 객체를 GC는 왜 안 치울까?

<details>
<summary>답 보기</summary>

static 필드가 GC 루트이기 때문이다. 루트에서 닿는 객체는 쓰지 않아도 살아 있는 것으로 본다. GC 루트는 힙 밖에서 힙 객체를 가리키는 시작점이고, 스레드 스택의 지역 변수, static 필드, JNI 참조가 여기에 해당한다.

누수를 찾을 때는 `jcmd <pid> GC.heap_dump`로 힙 덤프를 뜨고 의심 객체의 "path to GC roots"를 따라간다. 단계별 GC 시간은 `-Xlog:gc*`로 본다.

<details>
<summary>꼬리 문제. 루트에서 닿지 않는 객체는 왜 죽었다고 봐도 될까?</summary>

참조할 방법이 없기 때문이다. 코드가 그 객체에 다시 닿을 길이 없다.

</details>

</details>

### 4-02 [메커니즘] Mark & Sweep의 비용은 죽은 객체 수와 산 객체 수 중 어느 쪽에 비례할까?

<details>
<summary>답 보기</summary>

산 객체 수다. Mark & Sweep은 GC 루트에서 참조를 따라가며 살아 있는 객체에 표시(mark)하고, 표시되지 않은 객체를 회수(sweep)한다. 죽은 객체를 찾는 게 아니라 산 객체를 찾는다.

산 객체에 비례한다는 점이 Young GC를 싸게 만든다. Young의 객체는 대부분 금방 죽으니(4-07) 할 일도 적다.

<details>
<summary>꼬리 문제. sweep만 하면 무엇이 남을까?</summary>

단편화다. 메모리가 조각나서 compacting이나 evacuating이 따로 필요하다. 5-16의 CMS가 이걸로 사라졌다.

</details>

</details>

### 4-03 [정의] Parallel이면서 STW인 GC가 있을까?

<details>
<summary>답 보기</summary>

있다. 이름부터 Parallel GC다. Parallel과 Concurrent는 서로 다른 축이다. 4장과 5장 내내 나오는 용어 일곱 개다.

| 용어 | 뜻 |
| --- | --- |
| STW | 애플리케이션 스레드를 모두 멈춘다 |
| Concurrent | 애플리케이션과 동시에 GC가 진행된다 |
| Parallel | GC 작업을 여러 스레드가 나눈다 |
| Exact | 힙의 값이 포인터인지 정확히 안다 |
| Moving | 객체를 옮긴다 |
| Compacting | 살아 있는 객체를 한쪽으로 모은다 |
| Evacuating | 다른 영역으로 복사해 내보낸다 |

<details>
<summary>꼬리 문제. G1은 이 축에서 어디에 놓일까?</summary>

일부 단계를 concurrent로 한다. 5장 5-01의 표에서 수집기별로 비교한다.

</details>

</details>

### 4-04 [정의] 객체 헤더의 두 워드는 각각 무엇을 담을까?

<details>
<summary>답 보기</summary>

mark word(해시코드, 락 상태, GC age)와 klass word(클래스 메타데이터를 가리키는 포인터)다. 이 두 이름을 한 번 잊어버린 적이 있다.

64비트에서 압축 클래스 포인터를 쓰면 헤더가 12바이트이고, 정렬하고 나면 최소 객체 크기는 16바이트다. 헤더와 필드 배치는 JOL의 `ClassLayout.parseClass(Foo.class).toPrintable()`로 출력해 본다.

| 플래그 | 로컬 값 | 메모 |
| --- | --- | --- |
| `UseCompressedOops` | true | `{ergonomic}`, 힙 크기를 보고 JVM이 켠 값 |
| `UseCompactObjectHeaders` | false | JDK 25의 Compact Object Headers(JEP 519), 헤더를 8바이트로 줄이는 기능 |

<details>
<summary>꼬리 문제. 승격 기준인 age는 mark word에 몇 비트로 있을까?</summary>

4비트다. 그래서 최대 15다(4-11). klass word는 가상 메서드를 디스패치할 때 vtable에 접근하는 데 쓰인다(6-06).

</details>

</details>

### 4-05 [판단] 힙 31GB와 33GB 가운데 객체를 더 많이 담는 쪽은?

<details>
<summary>답 보기</summary>

31GB일 수 있다. 32GB를 넘기면 압축이 꺼져서 참조가 8바이트가 되기 때문이다. 힙은 늘었는데 담을 수 있는 객체가 오히려 준다.

Compressed oops는 힙이 약 32GB 이하일 때 참조를 8바이트 정렬 기준 32비트 오프셋으로 저장하고, 쓸 때 3비트 시프트해 주소를 복원하는 방식이다. 참조가 8바이트에서 4바이트가 되면 객체가 작아지고, 캐시에 더 많이 담긴다. 로컬 값은 `UseCompressedOops=true`(ergonomic)다.

<details>
<summary>꼬리 문제. 32GB 근처에서 힙을 정할 때 버린 대안은?</summary>

"힙은 클수록 좋다"는 선택이다. 32GB를 조금 넘기는 힙은 압축이 꺼진 만큼 손해를 본다.

</details>

</details>

### 4-06 [증명] Eden 크기가 그대로인데 할당률이 2배가 되면 Young GC는?

<details>
<summary>답 보기</summary>

2배 자주 일어난다. 할당률(allocation rate)은 초당 새로 할당하는 바이트 양이고, Young GC 빈도를 정한다. GC가 잦으면 객체가 나이를 빨리 먹어 조기 승격(4-13)도 는다.

GC 로그에서 Young GC 사이에 Eden이 늘어난 양을 간격으로 나누면 MB/s가 나온다. 어디서 할당하는지는 JFR의 allocation 이벤트로 찾는다.

<details>
<summary>꼬리 문제. 할당이 이렇게 잦은데 할당 자체는 왜 느리지 않을까?</summary>

TLAB 덕분이다(4-08).

</details>

</details>

### 4-07 [정의] GC가 젊은 객체만 따로 모아 자주 수집하는 근거는?

<details>
<summary>답 보기</summary>

약한 세대 가설(weak generational hypothesis)이다. 대부분의 객체는 금방 죽고, 오래된 객체가 젊은 객체를 참조하는 경우는 드물다는 가정이다. 맞으면 젊은 객체만 자주, 싸게 수집하고 오래된 영역은 드물게 수집하면 된다.

한 번 틀렸던 항목이다. 맞는지는 GC 로그에서 Young GC 뒤에 살아남는 비율로 본다. 비율이 낮으면 맞는 상태다.

<details>
<summary>꼬리 문제. 가설이 깨지는 애플리케이션은?</summary>

캐시처럼 중간 수명 객체가 많은 경우다. 조기 승격과 Old GC가 는다.

</details>

</details>

### 4-08 [메커니즘] 스레드 수십 개가 Eden 하나에 동시에 할당하는데 왜 락 경합이 안 날까?

<details>
<summary>답 보기</summary>

TLAB 때문이다. 스레드마다 Eden 일부를 미리 떼어 준 할당 버퍼라서, 스레드는 락 없이 포인터만 옮겨(bump-the-pointer) 할당한다.

`-Xlog:gc+tlab=debug`와 JFR의 `ObjectAllocationInNewTLAB`, `ObjectAllocationOutsideTLAB` 이벤트로 관찰한다.

<details>
<summary>꼬리 문제. TLAB과 TLB는 같은 걸까?</summary>

전혀 다르다. TLB는 CPU의 주소 변환 캐시다. 둘을 섞어서 한 번 틀린 적이 있다. [3편](/books/keyword-study/03-jit-hardware/)의 7-05에서 다시 나온다.

</details>

</details>

### 4-09 [메커니즘] Survivor는 왜 두 개일까?

<details>
<summary>답 보기</summary>

Hemispheric(semi-space) 수집 때문이다. 공간 두 개 중 하나만 쓰다가 GC 때 산 객체만 다른 쪽으로 복사하고, 원래 쪽은 통째로 비운다.

복사하면서 저절로 압축되고, 비용은 산 객체에만 비례한다.

<details>
<summary>꼬리 문제. 이 방식의 대가는?</summary>

Survivor 하나는 항상 비어 있어야 한다. 그만큼 공간을 쓰지 못한다.

</details>

</details>

### 4-10 [메커니즘] 요청 DTO와 싱글톤 빈 가운데 어느 쪽이 Old로 갈까?

<details>
<summary>답 보기</summary>

싱글톤 빈이다. 많이 쓰여서가 아니다. 객체는 Eden에 할당되고, Young GC에서 살아남으면 Survivor로 복사되고, Survivor 두 개 사이를 오가며 생존 횟수가 쌓이면 Tenured(Old)로 승격된다.

![Eden, Survivor 두 개, Old의 크기 비율과 객체가 옮겨 가는 경로. Eden과 Survivor는 8:1:1이다. Young GC마다 산 객체가 빈 Survivor로 복사되며 age가 1씩 늘고, 원래 공간은 비워진다. age가 임계값(최대 15)에 닿거나 Survivor가 넘치면 Old로 승격된다.](./heap-generations.svg)

요청 DTO는 맞혔다. 요청이 끝나면 버려지니 다음 Young GC에서 사라진다. 그다음 궁금해진 게 Spring 빈이었다. 싱글톤 빈은 애플리케이션 내내 참조가 살아 있으니 GC를 계속 살아남아 결국 Old로 간다.

<details>
<summary>꼬리 문제. 이 객체가 곧 죽을지 오래 살지는 무엇과 비교해야 말할 수 있을까?</summary>

Young GC 주기다. 객체의 수명이 Young GC 주기보다 짧으면 Young에서 죽는다. 이 비교를 처음에는 근거로 대지 못했다.

</details>

</details>

### 4-11 [증명] 승격 기준은 무엇이고, age 15가 안 돼도 승격될 수 있을까?

<details>
<summary>답 보기</summary>

GC를 몇 번 살아남았느냐(age)다. 참조 빈도가 아니다. "많이 읽힌 객체가 Old로 간다"는 답을 두 번 했고, 두 번 다 틀렸다.

| 플래그 | 로컬 값 | 뜻 |
| --- | --- | --- |
| `SurvivorRatio` | 8 | Eden과 두 Survivor가 8:1:1 |
| `MaxTenuringThreshold` | 15 | 이 age에 닿으면 승격 |
| `TargetSurvivorRatio` | 50 | Survivor 사용률 목표(%) |

15가 안 돼도 승격될 수 있다. Survivor 사용량이 `TargetSurvivorRatio`를 넘으면 JVM이 임계값을 동적으로 낮춘다. `-Xlog:gc+age=trace` 출력의 "Desired survivor size ... new threshold N" 줄에서 낮아진 값이 보인다.

<details>
<summary>꼬리 문제. Survivor가 아예 넘치면?</summary>

age와 무관하게 일찍 승격된다. age별 분포도 같은 `-Xlog:gc+age=trace` 출력에 찍힌다.

</details>

</details>

### 4-12 [메커니즘] Young GC는 Old를 다 훑지 않는다. Old 객체가 가리키는 Young 객체는 어떻게 살려 둘까?

<details>
<summary>답 보기</summary>

card table이다. Old 영역을 512바이트 카드로 나눈 표로, Old 객체에 참조를 쓸 때 쓰기 장벽(write barrier)이 해당 카드를 dirty로 표시한다. Young GC는 GC 루트와 dirty 카드만 추가로 훑는다.

card table과 write barrier는 처음 나왔을 때 둘 다 몰랐다. 약한 세대 가설의 두 번째 절반, "Old가 Young을 가리키는 경우는 드물다"에 기대서 Old 전체를 훑을 비용을 dirty 카드 몇 장으로 줄인다. 로컬 값은 `GCCardSizeInBytes=512`다.

![Old 영역이 512바이트 카드로 나뉘어 있다. Old 객체의 필드에 Young 객체 참조를 쓰면 쓰기 장벽이 그 카드를 dirty로 표시한다. Young GC는 GC 루트와 dirty 카드 한 장만 훑고 나머지 Old는 건너뛴다.](./card-table.svg)

<details>
<summary>꼬리 문제. 쓰기 장벽은 공짜일까?</summary>

아니다. 참조를 쓸 때마다 카드를 표시하는 비용이 붙는다. Old 객체가 Young 객체를 자주 가리키면 dirty 카드가 늘어 Young GC도 느려진다. 5장의 수집기들은 이 장벽을 더 많이 쓰고, 그만큼 처리량을 내준다.

</details>

</details>

### 4-13 [메커니즘] 곧 죽을 객체가 Old로 넘어가면 무엇이 비싸질까?

<details>
<summary>답 보기</summary>

Old GC와 Full GC다. 조기 승격(premature promotion)은 곧 죽을 객체가 Survivor가 작거나 GC가 너무 잦아서 Old로 넘어가는 현상이다. Old에서 죽은 객체는 비싼 Old GC나 Full GC로만 회수된다.

조기 승격이 늘면 Old가 빨리 차고 Full GC가 잦아진다. 원인을 거슬러 올라가면 4-06의 할당률과 Survivor 크기가 나온다. GC 로그로는 Young GC마다 Old가 얼마나 늘었는지 보고, Old GC 뒤에 그 대부분이 회수되면 조기 승격이다.

<details>
<summary>꼬리 문제. Young을 키우면 Young GC 시간도 늘어날까?</summary>

반드시 그렇지는 않다. Young GC 비용은 산 객체 수에 비례한다. 다만 경우에 따라 멈춤이 길어질 수 있어서 키운 뒤에 다시 잰다.

</details>

</details>

### 4-14 [판단] 지연이 중요한 API에 Parallel GC를 쓰면 안 되는 이유는?

<details>
<summary>답 보기</summary>

멈추는 동안 애플리케이션이 완전히 멈추기 때문이다. Parallel GC는 Young과 Old 모두 여러 스레드로 STW 수집하는 처리량 우선 수집기다. GC에 쓰는 시간 총량은 줄지만, 힙이 크면 Old 수집 멈춤이 길다.

로컬 값은 `ParallelGCThreads=10`(12코어 기준)이다. 1장의 처리량과 지연 가운데 처리량을 고른 수집기라 배치에 맞는다.

<details>
<summary>꼬리 문제. 반대로 Parallel GC가 맞는 작업은?</summary>

배치다. 멈춤보다 끝나는 시각이 중요하다.

</details>

</details>

### 4-15 [판단] 힙 약 980MB짜리 운영 서버에 -XX:+UseSerialGC를 명시했다. 말이 되는 설정일까?

<details>
<summary>답 보기</summary>

작은 힙과 적은 CPU라면 말이 된다. Serial GC는 GC 스레드 하나로 Young과 Old(SerialOld)를 STW 수집하는 가장 단순한 수집기이고, GC 스레드를 조율하는 비용과 쓰기 장벽 비용이 가장 적다.

한 커머스 서비스의 실제 운영 설정이다. JVM도 서버급이 아닌 머신(대략 CPU 2개 미만 또는 메모리 1792MB 미만)에서는 Serial을 자동으로 고른다. 이 기준은 HotSpot 소스에 근거한 것이고 출력으로는 확인하지 못했다. 맞는 선택인지는 `-Xlog:gc`로 Young과 Full 멈춤 시간을 재서 목표 p99와 비교해 판단한다. 힙이 커지면 Old 멈춤이 비례해서 길어진다.

<details>
<summary>꼬리 문제. 왜 G1이 아니라 Serial을 골랐을까?</summary>

5장의 Remembered Set(5-07)이 실마리다. G1의 고정 비용이 작은 힙에서는 상대적으로 크다. 그 판단이 그 서비스에서도 맞았는지는 GC 로그로 따로 재 봐야 한다.

</details>

</details>

## 5장. 멈춤을 줄이면 무엇을 내줄까

### 5-01 [판단] 멈춤도 짧고 처리량도 높은 GC가 없는 이유는?

<details>
<summary>답 보기</summary>

멈춤을 줄이려면 애플리케이션과 동시에 수집해야 하고, 그 대가로 장벽 비용과 GC 스레드 CPU를 더 써서 처리량이 준다. GC를 고르는 일은 멈춤 시간, 처리량, 메모리 가운데 무엇을 내줄지 고르는 일이다.

| 수집기 | 멈춤 방식 | 이 노트에서 본 특징 |
| --- | --- | --- |
| Serial | STW, GC 스레드 1개 | 조율과 장벽 비용이 가장 적다. 작은 힙과 적은 CPU에 맞다 |
| Parallel | STW, 여러 스레드 | 처리량 우선. 힙이 크면 Old 멈춤이 길다 |
| G1 | 일부 단계 concurrent | region 단위 수집, `MaxGCPauseMillis=200` 목표 |
| Shenandoah | 이동까지 concurrent | 멈춤이 힙 크기와 거의 무관. Oracle 빌드에는 없다 |
| ZGC | 마킹과 이동 대부분 concurrent | colored pointer와 load barrier. JDK 23부터 세대별이 기본 |
| Epsilon | 회수하지 않음 | 기준선 측정용. 힙이 차면 바로 OOM |

<details>
<summary>꼬리 문제. 수집기 비교는 어떻게 할까?</summary>

같은 부하에서 수집기만 바꿔 p99와 처리량, CPU 사용률을 비교한다.

</details>

</details>

### 5-02 [메커니즘] GC가 멈추라는 신호를 보냈는데 멈춤이 길어진다. 어디서 시간을 쓸까?

<details>
<summary>답 보기</summary>

safepoint에 도달하는 시간이다. safepoint는 JVM이 모든 애플리케이션 스레드를 멈춰 놓고 힙 상태를 안전하게 볼 수 있는 지점이다. 스레드는 바로 멈추지 않고, 메서드 반환이나 루프 back-edge 같은 다음 safepoint 확인 위치까지 가서 멈춘다.

이 도달 시간(time to safepoint)이 길면 멈춤도 길어진다. `-Xlog:safepoint`로 각 safepoint의 도달 시간과 멈춤 시간을 본다. GC 말고도 역최적화와 일부 진단 작업이 safepoint를 쓴다.

<details>
<summary>꼬리 문제. counted loop는 왜 safepoint를 늦출까?</summary>

확인 위치가 back-edge에 있는데, JIT이 반복 횟수가 정해진 루프에서는 그 확인을 뺄 수 있다는 정도로만 이해했다. 정확한 조건은 아직 출력으로 확인하지 못했다.

</details>

</details>

### 5-03 [메커니즘] 마킹 중에 애플리케이션이 참조를 바꾸면 살아 있는 객체를 놓칠 수 있다. 어떤 경우일까?

<details>
<summary>답 보기</summary>

Tri-color marking으로 보면 그 경우가 정확히 보인다. 객체를 흰색(미방문), 회색(방문했지만 자식 미처리), 검은색(자식까지 처리)으로 칠하며 마킹하는데, 검은 객체가 흰 객체를 가리키는 동시에 회색에서 그 흰 객체로 가는 경로가 끊기면 그 흰 객체는 끝까지 흰색으로 남는다.

검은 객체는 다시 보지 않으니, 그 흰 객체는 살아 있는데도 회수된다. 쓰기 장벽으로 이 경우를 막는다.

<details>
<summary>꼬리 문제. SATB와 incremental update는 이 문제를 어떻게 다르게 막을까?</summary>

SATB는 5-04에서 본다. 두 방식의 차이는 아직 정리하지 못했다.

</details>

</details>

### 5-04 [정의] G1은 마킹 중에 덮어쓰인 참조를 어떻게 놓치지 않을까?

<details>
<summary>답 보기</summary>

SATB(Snapshot-At-The-Beginning)다. 마킹을 시작한 시점에 살아 있던 객체를 모두 살아 있는 것으로 취급한다. 참조가 덮어쓰이기 전의 옛 값을 쓰기 장벽이 기록해 둔다.

G1이 이 방식을 쓴다.

<details>
<summary>꼬리 문제. SATB의 대가는?</summary>

마킹 중에 죽은 객체가 다음 주기까지 남는다(floating garbage).

</details>

</details>

### 5-05 [메커니즘] G1이라는 이름은 어디서 왔을까?

<details>
<summary>답 보기</summary>

Garbage First다. G1은 힙을 같은 크기의 region으로 나누고, region마다 Eden, Survivor, Old, Humongous 역할을 맡긴다. 역할이 고정된 연속 영역이 아니어서 쓰레기가 많은 region부터 골라 수집할 수 있다.

| 플래그 | 로컬 값 | 메모 |
| --- | --- | --- |
| `G1HeapRegionSize` | 8388608 (8MB) | ergonomic, 힙 크기로 정해진다 |
| `InitiatingHeapOccupancyPercent` | 45 | 동시 마킹 시작 점유율 |
| `MaxGCPauseMillis` | 200 | 보장이 아니라 목표 |

<details>
<summary>꼬리 문제. 동시 마킹은 언제 시작할까?</summary>

힙 점유율이 IHOP을 넘으면 시작한다. 로컬 값은 45%다.

</details>

</details>

### 5-06 [증명] G1 로그에 `Pause Young (Mixed)`가 찍혔다. 무엇을 수집한 걸까?

<details>
<summary>답 보기</summary>

Young region 전체와, 동시 마킹으로 쓰레기가 많다고 확인된 일부 Old region이다. Mixed collection이다.

G1은 Old 전체를 한 번에 수집하지 않는다. 목표 멈춤 시간 안에 들어갈 만큼만 Old region을 골라 Young과 함께 나눠 수집한다.

<details>
<summary>꼬리 문제. 어떤 Old region을 고를까?</summary>

동시 마킹 결과 쓰레기가 많은 region이다. 이름 그대로 Garbage First다.

</details>

</details>

### 5-07 [메커니즘] region 하나만 수집할 때 다른 region에서 오는 참조는 어떻게 알까?

<details>
<summary>답 보기</summary>

Remembered Set(RSet)이다. region마다 "외부에서 나를 가리키는 위치"를 기록한 집합이고, G1은 region을 수집할 때 RSet을 루트처럼 쓴다. 4장 card table(4-12)을 일반화한 구조다. card table이 Old에서 Young으로 가는 참조만 기록했다면, RSet은 region 사이의 참조를 기록한다.

대가로 메모리와 쓰기 장벽 비용이 Parallel이나 Serial보다 크다. 작은 힙에서는 이 고정 비용이 상대적으로 커서 Serial보다 불리할 수 있다.

<details>
<summary>꼬리 문제. 4-15의 "왜 Serial을 명시했을까?"에 이게 어떻게 이어질까?</summary>

작은 힙이라 RSet의 고정 비용을 낼 이유가 적다는 근거가 된다. 그 서비스에서도 맞았는지는 GC 로그로 재야 한다.

</details>

</details>

### 5-08 [증명] 로컬 G1에서 몇 바이트짜리 객체부터 Humongous가 될까?

<details>
<summary>답 보기</summary>

4MB 이상이다. Humongous object는 region 크기의 절반 이상인 객체로, 연속된 region에 바로 Old처럼 할당된다. 로컬 region이 8MB(`G1HeapRegionSize=8388608`)라서 그 절반이다.

로그의 `Humongous regions` 수를 본다.

<details>
<summary>꼬리 문제. 큰 배열이 humongous로 잡히면 무엇이 문제일까?</summary>

Young에서 싸게 죽을 기회가 없다. 연속 region을 못 구하면 Full GC가 날 수 있다.

</details>

</details>

### 5-09 [증명] G1에서도 Full GC가 날까? 로그에서 무엇을 찾을까?

<details>
<summary>답 보기</summary>

난다. 동시 수집이 할당 속도를 못 따라가 공간이 부족해지면 전체 힙을 STW로 수집한다. JDK 10부터 Full GC도 병렬로 돌지만 여전히 긴 멈춤이다.

로그에서 `Pause Full`과 원인(`Allocation Failure`, `G1 Humongous Allocation`)을 찾는다.

<details>
<summary>꼬리 문제. 원인이 `G1 Humongous Allocation`이면 무엇부터 볼까?</summary>

큰 배열 같은 humongous 객체의 할당이다(5-08).

</details>

</details>

### 5-10 [판단] MaxGCPauseMillis를 200에서 10으로 낮추면 좋아질까?

<details>
<summary>답 보기</summary>

오히려 나빠질 수 있다. 한 번에 수집하는 region이 줄어 GC가 더 자주 돈다. 처리량이 떨어지고, 결국 할당 속도를 못 따라가면 Full GC가 난다.

`MaxGCPauseMillis`는 G1이 지키려는 멈춤 목표다. 보장이 아니다. 로컬 값은 200이다.

<details>
<summary>꼬리 문제. 그럼 목표를 어떻게 정할까?</summary>

NFR의 p99 목표에서 거꾸로 끌어내고, 바꾼 뒤 p99와 처리량을 같이 잰다.

</details>

</details>

### 5-11 [정의] 객체를 옮기는 도중에 애플리케이션이 그 객체를 읽으면 어느 사본을 봐야 할까?

<details>
<summary>답 보기</summary>

Forwarding pointer(Brooks pointer)가 이 문제를 푼다. 객체마다 "현재 사본이 어디 있는지" 가리키는 포인터를 두고, 접근할 때 그 포인터를 따라가게 한다. 옮기기 전에는 자기 자신을, 옮긴 뒤에는 새 사본을 가리킨다.

초기 Shenandoah가 이 방식을 썼고, 나중에 load reference barrier 방식으로 바뀌었다.

<details>
<summary>꼬리 문제. Brooks pointer의 비용은?</summary>

객체마다 추가 공간과 간접 참조 비용이 든다.

</details>

</details>

### 5-12 [메커니즘] 마킹을 동시에 해도 멈춤이 힙 크기에 따라 늘어난다. 왜일까?

<details>
<summary>답 보기</summary>

이동(compacting, evacuating)이 STW라서다. Shenandoah는 객체 이동(evacuation)까지 애플리케이션과 동시에 하는 수집기다. 그래서 멈춤이 힙 크기와 거의 무관하다.

이동까지 동시에 하려면 옮기는 도중의 객체에 접근하는 경우를 처리해야 하고, 그게 5-11의 포인터다. 장벽이 늘어나는 만큼 처리량을 내준다.

<details>
<summary>꼬리 문제. Shenandoah는 어느 배포판에나 있을까?</summary>

아니다. Oracle 빌드에는 없다(3-15).

</details>

</details>

### 5-13 [메커니즘] ZGC는 옮긴 객체의 참조를 언제 고칠까?

<details>
<summary>답 보기</summary>

참조를 읽는 순간이다. ZGC는 참조 포인터의 일부 비트에 GC 상태(색)를 넣고(colored pointer), 참조를 읽을 때 load barrier가 그 비트를 검사해 필요하면 고친다.

포인터 자체에 표시를 넣어 읽는 순간 고치는 셈이다. Shenandoah처럼 장벽이 늘어나는 만큼 처리량을 내준다.

<details>
<summary>꼬리 문제. ZGC가 STW로 남기는 일은?</summary>

루트 처리 정도다. 마킹과 이동은 거의 모두 동시에 한다.

</details>

</details>

### 5-14 [정의] JDK 25의 ZGC는 세대별일까?

<details>
<summary>답 보기</summary>

그렇다. JDK 21에 세대별 ZGC가 추가됐고(JEP 439), JDK 23에서 기본 모드가 됐으며(JEP 474), JDK 24에서 비세대 모드가 제거됐다(JEP 490).

4장의 약한 세대 가설을 이용해 Young을 자주 수집하니, 할당률이 높은 앱에서 효율이 좋아진다.

<details>
<summary>꼬리 문제. 세대 구분이 할당률 높은 앱에 왜 유리할까?</summary>

금방 죽는 객체를 Young에서 싸게 치울 수 있기 때문이다(4-07).

</details>

</details>

### 5-15 [정의] CPU 소켓이 여러 개인 서버에서 GC가 메모리 위치를 신경 쓰는 이유는?

<details>
<summary>답 보기</summary>

NUMA 때문이다. CPU 소켓마다 가까운 메모리가 따로 있어서 먼 메모리 접근이 느리다. OpenJ9의 Balanced 같은 수집기는 region을 노드별로 배치해 원격 메모리 접근을 줄인다.

위 기준 환경의 기본값은 `UseNUMA=false`(ergonomic)다.

<details>
<summary>꼬리 문제. 노트북에서 NUMA를 켜지 않는 이유는?</summary>

ergonomic 값이라 JVM이 하드웨어를 보고 정한다. 어떤 기준으로 끄는지는 확인하지 못했다.

</details>

</details>

### 5-16 [정의] CMS는 왜 사라졌을까?

<details>
<summary>답 보기</summary>

compaction이 없어 단편화가 쌓이고 유지 비용이 커서다. CMS는 동시 마크 스윕 수집기였고, JDK 14에서 제거됐다(JEP 363).

4-02에서 sweep만 하면 단편화가 남는다고 적은 그대로다. Shenandoah와 ZGC가 이동까지 동시에 하려고 애쓴 이유를 CMS가 거꾸로 보여 준다.

<details>
<summary>꼬리 문제. CMS를 대신하는 수집기는?</summary>

멈춤을 줄이려는 쪽이라면 G1, Shenandoah, ZGC다(5-01 표).

</details>

</details>

### 5-17 [판단] 아무것도 회수하지 않는 GC는 어디에 쓸까?

<details>
<summary>답 보기</summary>

GC 비용을 0으로 만든 기준선 측정, 수명이 아주 짧은 작업, 할당 압력 테스트다. Epsilon은 메모리를 할당만 하고 회수하지 않는 수집기다(JEP 318, JDK 11).

힙이 차면 바로 OOM이다. 운영 서비스에 쓰면 안 되는 이유가 이 한 줄이다.

<details>
<summary>꼬리 문제. Epsilon으로 잰 숫자와 다른 수집기 숫자의 차이는 무엇을 뜻할까?</summary>

그 수집기가 쓰는 GC 비용이다. 같은 부하에서 비교해야 뜻이 있다.

</details>

</details>

---

3-08에서 미뤄 둔 질문이 끝까지 남는다. 딱 한 번 호출되는 `main`은 언제 컴파일될까? [3편](/books/keyword-study/03-jit-hardware/)은 그 출력에서 시작한다.

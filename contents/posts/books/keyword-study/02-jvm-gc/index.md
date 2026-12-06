---
title: "키워드 학습 2편: JVM과 GC"
description: "요청 DTO와 싱글톤 빈 가운데 어느 쪽이 언제 Old로 갈까? 『Optimizing Cloud Native Java』 3장부터 5장까지의 키워드 50개를 스스로 묻고, 로컬 JVM 플래그로 답을 확인한 노트."
date: 2026-11-11
update: 2026-11-11
tags:
  - 독서
  - JVM
  - GC
---

[1편](/books/keyword-study/01-performance/)을 정리하고 나니 지연 분포의 긴 꼬리가 계속 걸렸다. 꼬리를 만드는 원인으로 GC 멈춤이 가장 먼저 떠올랐는데, GC를 설명하려면 JVM이 클래스를 읽고 메모리를 나누는 방식부터 알아야 했다.

2편은 3장 JVM 개요, 4장 GC 기초, 5장 고급 GC다. 1편과 같이 질문을 소제목으로 두고, 정의와 다른 키워드로 이어지는 원인과 결과, 이어서 떠오른 질문의 답을 적었다. "로컬 값"이라고 적은 플래그는 내 노트북의 Temurin 25.0.4.1에서 `-XX:+PrintFlagsFinal`로 출력한 값이다.

## 3장. JVM은 클래스를 어떻게 읽고 실행할까

### 로컬에서는 되는데 운영에서 ClassNotFoundException이 나면 무엇부터 볼까?

클래스로더는 Bootstrap, Platform(자바 9 이전에는 Extension), Application 순서로 이어진다. 클래스 요청을 받으면 먼저 부모에게 넘기고, 부모가 못 찾을 때만 자기가 찾는다.

부모 위임 덕분에 애플리케이션이 `java.lang.String` 같은 핵심 클래스를 바꿔치기하지 못한다. 셋 다 못 찾으면 `ClassNotFoundException`이 난다. 로컬에서 되고 운영에서 안 된다면 빌드 산출물과 운영 classpath가 다르다는 뜻이다.

어느 jar에서 읽었는지는 어떻게 볼까? `-Xlog:class+load=info`(또는 `-verbose:class`)를 켜면 클래스마다 한 줄씩 찍힌다.

```text
[class,load] com.foo.Bar source: file:/app/lib/foo.jar
```

`ClassNotFoundException`(CNFE)과 `NoClassDefFoundError`(NCDFE)는 어떻게 다를까? CNFE는 `Class.forName`처럼 이름으로 클래스를 동적으로 찾다가 못 찾은 경우다. 코드가 예상하고 잡을 수 있으니 Exception이다. NCDFE는 컴파일 때 있던 클래스를 실행 중 링크하다가 못 쓰게 된 경우다. 환경이 깨진 상태로 보고 Error로 던진다.

NCDFE만 로그에 있고 원인이 안 보이면 어디를 볼까? static 초기화 블록이 예외를 던지면 처음에는 `ExceptionInInitializerError`가 나고, 그 뒤로 같은 클래스에 접근할 때마다 NCDFE가 난다. 그래서 로그를 위로 올려 최초의 `ExceptionInInitializerError`부터 찾는다.

### 바이트코드는 이름 대신 무엇으로 서로를 가리킬까?

상수 풀(constant pool)은 클래스 파일 안의 상수 테이블이다. 문자열 리터럴과 클래스, 메서드, 필드 참조를 번호(`#n`)로 담고, 바이트코드는 그 번호로 참조한다.

바이트코드에 이름을 직접 쓰지 않으니 클래스 파일이 작아진다. 대신 실행 중에 심볼 참조를 실제 주소로 바꾸는 단계가 필요하고, 그게 resolution이다. 3장 앞부분에서 본 클래스로더가 클래스를 읽은 뒤 이 번호들이 하나씩 실제 대상에 연결된다.

직접 보려면 `javap -v`로 클래스 파일을 연다. `Constant pool:` 섹션에서 `#7 = Methodref #8.#9`, 바이트코드에서 `ldc #13` 같은 줄을 볼 수 있다. Hello World 한 줄로 상수 풀을 따라간 과정은 [상수 풀 글](/backend/java/constant-pool/)에 따로 적었다.

`javap -v`는 언제 쓸까? 소스가 아니라 빌드 산출물로 "실제로 어떻게 컴파일됐나"를 볼 때다. Kotlin의 숨은 할당, 람다가 invokedynamic으로 바뀌었는지, 클래스 파일 버전(major version 69가 Java 25)을 확인한다.

```bash
javap -v -p build/classes/kotlin/main/.../Foo.class
```

`(II)I`는 무슨 뜻일까? 메서드 디스크립터다. int 2개를 받고 int를 반환한다.

### JVM은 바이트코드를 어떻게 실행할까?

JVM은 스택 기반 머신이다. 바이트코드 명령이 레지스터가 아니라 피연산자 스택에 값을 넣고 꺼내며 계산한다. 바이트코드 인터프리터는 이 명령을 한 개씩 읽어 수행하는 루프이고, HotSpot은 템플릿 인터프리터를 쓴다.

`a + b`는 `iload_1`, `iload_2`, `iadd`가 된다. 레지스터 개수를 가정하지 않으니 어떤 CPU에서도 같은 바이트코드가 돈다. 대신 명령마다 해석 비용이 들어서 느리다. 그래서 HotSpot은 자주 실행되는 코드(핫스팟)를 찾아 그 부분만 기계어로 컴파일한다. 이름도 여기서 왔다. 실제 레지스터 배정은 JIT이 맡는다. 피연산자 스택에 값이 쌓이는 모습은 [3장 글](/books/optimizing-java/chapter-03-jvm/)의 그림으로 정리해 뒀다.

JIT은 무엇을 단위로 컴파일할까? 메서드 단위다. 오래 도는 루프는 OSR(On-Stack Replacement)로 실행 중에 교체한다. `-XX:+PrintCompilation` 출력에서 `%` 표시가 OSR 컴파일이다.

JIT은 컴파일할 때 무엇을 근거로 삼을까? 워밍업 동안 인터프리터와 C1이 메서드별 MethodData에 카운터를 쌓는다. 호출 지점마다 실제로 들어온 receiver 클래스(최대 2개, 로컬 값 `TypeProfileWidth=2`), 분기마다 taken과 not-taken 횟수, null이 온 적이 있는지를 기록한다. C2는 이 카운터로 "여기엔 항상 이 클래스만 온다"고 가정해 인라이닝하고, 한 번도 안 탄 분기는 아예 컴파일하지 않는다.

그럼 AOT와는 무엇이 다를까? AOT는 실행 전에 컴파일해서 시작이 빠르다. 대신 실행 중 프로파일이 없어 투기적 최적화가 약하고, 대상 CPU를 넓게 가정해야 하고, 리플렉션과 동적 로딩에 제약이 있다. 짧게 뜨고 끝나는 서버리스나 배치라면 AOT가 유리하다.

인터프리터만 쓰면 얼마나 느릴까? `-Xint`로 인터프리터만 쓰게 하고 실행 시간을 비교해 볼 수 있다.

루프 하나만 도는 `main`은 한 번만 호출되는데 언제 컴파일될까? 이 질문은 여기서 답하지 못했다. [3편](/books/keyword-study/03-jit-hardware/)에서 직접 돌려 본 출력으로 답한다.

### 컨테이너 1400m 가운데 힙 말고 무엇이 메모리를 쓸까?

JVM 메모리는 힙(객체, 모든 스레드 공유), 스레드별 스택(프레임, 지역 변수), 메타스페이스(클래스 메타데이터, 네이티브 메모리)로 나뉜다. 이 밖에 코드 캐시와 다이렉트 버퍼도 힙 밖 메모리다. 자바의 플랫폼 스레드는 OS 스레드와 1:1로 대응하고, 스레드마다 스택을 따로 잡는다.

이 구분은 컨테이너 메모리 한도를 정할 때 그대로 숫자가 된다. 한 커머스 서비스의 운영 설정은 컨테이너 `mem_limit`이 1400m이고 힙이 그 70%다.

![컨테이너 한도 1400m 가운데 힙이 70%인 980m를 쓰고, 남은 420m에 메타스페이스, 코드 캐시, 200개가 넘는 스레드 스택, GC 자료구조가 들어간다.](./container-memory.svg)

힙 980m를 빼고 남은 420m에 메타스페이스, 코드 캐시, 200개가 넘는 스레드 스택, GC 자료구조가 모두 들어가야 한다. 스레드 스택이 여기 들어가는 이유가 1:1 대응이다. 스케줄링은 OS가 하고, 스택 크기는 로컬 값으로 `ThreadStackSize=2048`(KB, macOS aarch64)이다. Linux x64 기본값은 1MB로 알려져 있지만 직접 확인하지는 못했다.

영역별 크기는 어떻게 볼까? `-XX:NativeMemoryTracking=summary`를 켠 상태에서 `jcmd <pid> VM.native_memory summary`로 본다.

GC는 힙만 정리할까? 주 대상은 힙이다. 메타스페이스는 조건이 붙는다. 클래스 로더가 수거되면 그 로더가 올린 클래스가 언로드되면서 메타스페이스가 줄어든다.

스레드를 1만 개 만들면 어떻게 될까? 스레드 하나가 스택을 예약하니 위 그림의 420m가 버티지 못한다. 수만 개를 만들기 어려운 이유가 이 예약이다. 이 제약을 바꾸는 쪽이 조금 뒤의 가상 스레드다.

### 한 스레드가 쓴 값은 다른 스레드에 언제 보일까?

JMM(Java Memory Model)은 멀티스레드에서 한 스레드의 쓰기가 다른 스레드에 언제 보이는지를 happens-before 규칙으로 정한 명세다.

CPU와 컴파일러는 성능을 위해 명령을 재배치하고 값을 캐시에 둔다. 그래서 규칙이 없으면 한 스레드가 쓴 값을 다른 스레드가 못 보거나 순서가 뒤바뀐 채로 본다. JMM은 volatile, synchronized, final 같은 규칙으로 "이 경우엔 반드시 보인다"를 보장한다. CPU마다 재배치 허용 범위가 다르다는 하드웨어 쪽 사정은 [3편](/books/keyword-study/03-jit-hardware/)의 하드웨어 메모리 모델에서 이어진다.

volatile은 원자성도 보장할까? 아니다. 가시성과 순서만 보장한다. `count++` 같은 읽고 쓰는 연산은 volatile이어도 원자적이지 않다.

재배치는 직접 볼 수 있을까? jcstress로 관찰할 수 있다.

### 가상 스레드는 무엇을 바꾸고 무엇을 못 바꿀까?

가상 스레드(virtual thread)는 JVM이 스케줄하는 가벼운 스레드다. 적은 수의 캐리어(플랫폼) 스레드 위에 올라탔다 내렸다 한다.

블로킹 I/O를 만나면 캐리어에서 내려와 캐리어를 다른 가상 스레드에 넘긴다. 그래서 I/O 대기가 많은 서버에서 스레드 수 제한이 사라진다. JDK 21(JEP 444)에서 정식 기능이 됐고, JDK 24(JEP 491)에서 synchronized 안에서 캐리어에 고정되는(pinning) 문제가 해결됐다. 고정 여부는 JFR의 `jdk.VirtualThreadPinned` 이벤트로 본다.

CPU 바운드 작업도 빨라질까? 아니다. 기다리는 시간을 줄이는 게 아니라 기다리는 동안 캐리어를 놓아주는 기술이다.

가상 스레드를 쓰면 Hikari 풀 10은 어떻게 될까? 스레드 수 제한이 사라지면 하위 자원이 새 병목이 된다. 1편의 용량 식대로 스레드가 몇 개든 DB 구간은 여전히 커넥션 10개가 상한이다.

캐리어에서 내려오는 지점은 어디일까? 소켓을 읽는 코드에서 가상 스레드인지 확인하는 분기가 있다. [4편](/books/keyword-study/04-deep-dive/)에서 JDK 25 소스로 확인했다.

### 돌고 있는 JVM은 무엇으로 들여다볼까?

JMX는 JVM 내부 지표를 MBean으로 노출하는 표준이다. VisualVM은 그걸 보여 주는 GUI이고, jstat은 GC와 클래스 로딩 통계를 주기적으로 찍는 명령줄 도구다. Java Agent는 `-javaagent`로 붙어서 `main`보다 먼저 `premain`을 실행하고, `ClassFileTransformer`로 클래스가 로드될 때 바이트코드를 고쳐 계측 코드를 넣는다. Attach API를 쓰면 이미 돌고 있는 JVM에도 `agentmain`으로 붙을 수 있다.

앞의 둘은 JVM이 이미 내놓은 지표를 읽고, 에이전트는 클래스 로딩 시점에 끼어들어 지표를 새로 만든다. 그래서 에이전트는 클래스 로딩 시간과 메모리를 늘린다. Datadog 같은 APM이 코드 수정 없이 붙는 방식이 이것이다.

jstat은 무엇을 찍을까? `jstat -gcutil <pid> 1000`은 1초마다 S0, S1, E, O, M 사용률(%)과 YGC, FGC 횟수를 출력한다. 4장의 Eden과 Survivor가 이 칼럼들이다.

에이전트가 붙어 있는지는 어떻게 알까? `jcmd <pid> VM.flags`나 시작 로그에서 `-javaagent`를 찾는다. 시작 시간을 잴 때는 에이전트 비용을 함께 반영해야 한다.

### JDK는 어디서 받은 것이고 버전은 어떻게 고를까?

Oracle JDK와 OpenJDK는 같은 OpenJDK 소스에서 빌드하고, 차이는 라이선스와 지원 정책이다. 자바는 6개월마다 기능 릴리스가 나오고, 그중 2년마다 LTS가 나온다(8, 11, 17, 21, 25). GraalVM은 자바로 작성된 Graal JIT 컴파일러와, 자바 앱을 네이티브 실행 파일로 만드는 Native Image를 포함한 JDK 배포판이다.

Temurin, Corretto 같은 배포판도 같은 소스를 빌드해서 TCK 인증을 받는다. 다만 일부 기능은 배포판마다 포함 여부가 다르다. 예를 들어 Oracle 빌드에는 Shenandoah가 없다. 그래서 수집기를 고를 때 배포판도 같이 봐야 한다.

내 노트북의 배포판은? `java -version` 출력의 vendor 문자열로 본다. 운영은 보통 LTS를 쓰고, 앞의 커머스 서비스도 JDK 25 LTS다.

```text
openjdk version "25.0.4.1" 2026-08-18 LTS
```

Native Image는 왜 빨리 뜰까? 닫힌 세계(closed world)를 가정하고 빌드 시점에 도달 가능한 코드만 컴파일한다. 그래서 시작이 빠르고 메모리를 적게 쓴다. 대신 리플렉션과 동적 프록시는 설정이 필요하고, 최고 성능(peak)은 C2 JIT보다 낮을 수 있다. 3편의 AOT 이야기와 이어진다.

### 자바 밖 네이티브 코드를 부르면 왜 비쌀까?

JNI 호출은 자바와 네이티브 코드 사이를 오가며 스레드 상태 전환과 인자 변환이 필요하다. 그리고 JIT이 네이티브 코드 안을 인라이닝하지 못한다.

인라이닝이 막히면 그 뒤에 따라오는 최적화도 같이 막힌다. 3편에서 인라이닝이 다른 최적화의 범위를 넓힌다고 적었는데, JNI 경계는 그 범위가 끊기는 자리다.

대안은 무엇일까? JDK 22에서 정식 기능이 된 FFM API(Foreign Function & Memory)다.

## 4장. GC는 무엇을 언제 치울까

### GC는 무엇을 기준으로 살아 있는 객체를 고를까?

Mark & Sweep은 GC 루트에서 참조를 따라가며 살아 있는 객체에 표시(mark)하고, 표시되지 않은 객체를 회수(sweep)하는 방식이다. GC 루트는 힙 밖에서 힙 객체를 가리키는 시작점이다. 스레드 스택의 지역 변수, static 필드, JNI 참조가 여기에 해당한다.

죽은 객체를 찾는 게 아니라 산 객체를 찾는 방식이라, 비용이 산 객체 수에 비례한다. 루트에서 닿지 않는 객체는 참조할 방법이 없으니 죽은 것으로 본다. sweep만 하면 메모리가 조각나서 compacting이나 evacuating이 따로 필요하다. 이 용어들이 4장과 5장 내내 나와서 표로 정리했다.

| 용어 | 뜻 |
| --- | --- |
| STW | 애플리케이션 스레드를 모두 멈춘다 |
| Concurrent | 애플리케이션과 동시에 GC가 진행된다 |
| Parallel | GC 작업을 여러 스레드가 나눈다 |
| Exact | 힙의 값이 포인터인지 정확히 안다 |
| Moving | 객체를 옮긴다 |
| Compacting | 살아 있는 객체를 한쪽으로 모은다 |
| Evacuating | 다른 영역으로 복사해 내보낸다 |

Parallel이면서 STW인 GC가 있을까? 있다. 이름부터 Parallel GC다. Parallel과 Concurrent는 서로 다른 축이다. G1은 일부 단계를 concurrent로 한다.

산 객체에 비례한다는 게 Young GC에 왜 유리할까? 뒤의 약한 세대 가설대로 Young의 객체는 대부분 금방 죽는다. 산 객체가 적으니 Young GC가 싸다.

static 컬렉션에 계속 넣으면 왜 누수가 될까? static 필드는 GC 루트다. 루트에서 닿는 객체는 쓰지 않아도 살아 있는 것으로 본다. 찾을 때는 `jcmd <pid> GC.heap_dump`로 힙 덤프를 뜨고 의심 객체의 "path to GC roots"를 따라간다. 단계별 GC 시간은 `-Xlog:gc*`로 본다.

### 객체 헤더에는 무엇이 들어 있고, 참조는 왜 4바이트일까?

객체 헤더는 mark word(해시코드, 락 상태, GC age)와 klass word(클래스 메타데이터를 가리키는 포인터)로 이뤄진다. Compressed oops는 힙이 약 32GB 이하일 때 참조를 8바이트 정렬 기준 32비트 오프셋으로 저장하고, 쓸 때 3비트 시프트해 주소를 복원하는 방식이다.

64비트에서 압축 클래스 포인터를 쓰면 헤더가 12바이트이고, 정렬하고 나면 최소 객체 크기는 16바이트다. 참조가 8바이트에서 4바이트가 되면 객체가 작아지고, 캐시에 더 많이 담긴다. 헤더와 필드 배치는 JOL의 `ClassLayout.parseClass(Foo.class).toPrintable()`로 출력해 본다.

| 플래그 | 로컬 값 | 메모 |
| --- | --- | --- |
| `UseCompressedOops` | true | `{ergonomic}`, 힙 크기를 보고 JVM이 켠 값 |
| `UseCompactObjectHeaders` | false | JDK 25의 Compact Object Headers(JEP 519), 헤더를 8바이트로 줄이는 기능 |

klass word는 어디에 쓰일까? 가상 메서드를 디스패치할 때 klass word로 vtable에 접근한다. [3편](/books/keyword-study/03-jit-hardware/)의 klass word와 vtable에서 이어진다.

힙 31GB와 33GB 중 어느 쪽이 나을까? 32GB를 넘기면 압축이 꺼져서 참조가 8바이트가 된다. 힙은 늘었는데 담을 수 있는 객체가 오히려 줄 수 있다.

승격 기준인 age는 헤더 어디에 있을까? mark word에 4비트로 저장된다. 그래서 최대 15다. 조금 뒤의 승격 기준에서 이어진다.

### 왜 젊은 객체만 따로 모아 자주 수집할까?

약한 세대 가설(weak generational hypothesis)은 대부분의 객체는 금방 죽고, 오래된 객체가 젊은 객체를 참조하는 경우는 드물다는 가정이다. 할당률(allocation rate)은 초당 새로 할당하는 바이트 양이다. TLAB은 스레드마다 Eden 일부를 미리 떼어 준 할당 버퍼다.

가설이 맞으면 젊은 객체만 자주, 싸게 수집하고 오래된 영역은 드물게 수집하면 된다. 이때 Young GC 빈도를 정하는 게 할당률이다. Eden 크기가 그대로인데 할당률이 2배가 되면 Young GC도 2배 자주 일어난다. GC가 잦으면 객체가 나이를 빨리 먹어 조기 승격도 는다. 할당이 이렇게 잦으니 할당 자체도 싸야 한다. 모든 스레드가 Eden 하나에 할당하면 동기화가 필요한데, TLAB 덕분에 스레드는 락 없이 포인터만 옮겨(bump-the-pointer) 할당한다.

할당률은 어떻게 잴까? GC 로그에서 Young GC 사이에 Eden이 늘어난 양을 간격으로 나누면 MB/s가 나온다. 어디서 할당하는지는 JFR의 allocation 이벤트로 찾는다.

가설이 맞는지는 어떻게 확인할까? GC 로그에서 Young GC 뒤에 살아남는 비율이 낮으면 맞는 상태다. 캐시처럼 중간 수명 객체가 많으면 가설이 깨지고 조기 승격과 Old GC가 는다.

TLAB과 TLB는 같은 걸까? 아니다. TLB는 CPU의 주소 변환 캐시다(3편). TLAB은 `-Xlog:gc+tlab=debug`와 JFR의 `ObjectAllocationInNewTLAB`, `ObjectAllocationOutsideTLAB` 이벤트로 관찰한다.

### 요청 DTO와 싱글톤 빈 가운데 어느 쪽이 언제 Old로 갈까?

객체는 Eden에 할당되고, Young GC에서 살아남으면 Survivor로 복사된다. Survivor 두 개 사이를 오가며 GC 생존 횟수(age)가 쌓이면 Tenured(Old)로 승격된다. Survivor가 두 개인 이유는 Hemispheric(semi-space) 수집 때문이다. 공간 두 개 중 하나만 쓰다가 GC 때 산 객체만 다른 쪽으로 복사하고, 원래 쪽은 통째로 비운다.

처음에는 "많이 쓰이는 객체가 Old로 간다"고 생각했다. 틀렸다. 승격은 참조 빈도가 아니라 GC를 몇 번 살아남았느냐로 정해진다.

![Eden, Survivor 두 개, Old의 크기 비율과 객체가 옮겨 가는 경로. Eden과 Survivor는 8:1:1이다. Young GC마다 산 객체가 빈 Survivor로 복사되며 age가 1씩 늘고, 원래 공간은 비워진다. age가 임계값(최대 15)에 닿거나 Survivor가 넘치면 Old로 승격된다.](./heap-generations.svg)

복사하면서 저절로 압축되고, 비용은 산 객체에만 비례한다. 대가로 Survivor 하나는 항상 비어 있어야 한다. 요청 DTO는 요청이 끝나면 죽어서 다음 Young GC에서 사라진다. 싱글톤 빈은 애플리케이션 내내 참조가 살아 있으니 GC를 계속 살아남아 결국 Old로 간다. 많이 쓰여서가 아니다.

| 플래그 | 로컬 값 | 뜻 |
| --- | --- | --- |
| `SurvivorRatio` | 8 | Eden과 두 Survivor가 8:1:1 |
| `MaxTenuringThreshold` | 15 | 이 age에 닿으면 승격 |
| `TargetSurvivorRatio` | 50 | Survivor 사용률 목표(%) |

age가 15가 안 돼도 승격될까? 된다. Survivor 사용량이 `TargetSurvivorRatio`를 넘으면 JVM이 임계값을 동적으로 낮춘다. `-Xlog:gc+age=trace` 출력의 "Desired survivor size ... new threshold N" 줄에서 낮아진 값이 보인다. Survivor가 아예 넘치면 age와 무관하게 일찍 승격된다.

age별 분포는 어떻게 볼까? 위와 같은 `-Xlog:gc+age=trace`다.

### Young GC는 Old를 다 훑지 않는데 어떻게 정확할까?

card table은 Old 영역을 512바이트 카드로 나눈 표다. Old 객체에 참조를 쓸 때 쓰기 장벽(write barrier)이 해당 카드를 dirty로 표시한다. Young GC는 GC 루트와 dirty 카드만 추가로 훑는다.

Old 객체가 Young 객체를 가리키면, 그 Young 객체는 루트에서 닿지 않아도 살아 있다. 그렇다고 Young GC마다 Old 전체를 훑으면 Young GC가 싸다는 전제가 무너진다. card table은 약한 세대 가설의 두 번째 절반, "Old가 Young을 가리키는 경우는 드물다"에 기대서 이 비용을 dirty 카드 몇 장으로 줄인다.

![Old 영역이 512바이트 카드로 나뉘어 있다. Old 객체의 필드에 Young 객체 참조를 쓰면 쓰기 장벽이 그 카드를 dirty로 표시한다. Young GC는 GC 루트와 dirty 카드 한 장만 훑고 나머지 Old는 건너뛴다.](./card-table.svg)

로컬 값은 `GCCardSizeInBytes=512`다.

가정이 깨지면 어떤 비용이 생길까? Old 객체가 Young 객체를 자주 가리키면 dirty 카드가 늘어서 Young GC가 느려진다.

쓰기 장벽은 공짜일까? 아니다. 참조를 쓸 때마다 카드를 표시하는 비용이 붙는다. 5장의 수집기들은 이 장벽을 더 많이 쓰고, 그만큼 처리량을 내준다.

### 곧 죽을 객체가 Old로 가면 무엇이 문제일까?

조기 승격(premature promotion)은 곧 죽을 객체가 Survivor가 작거나 GC가 너무 잦아서 Old로 넘어가는 현상이다.

Old에서 죽은 객체는 비싼 Old GC나 Full GC로만 회수된다. 조기 승격이 늘면 Old가 빨리 차고, Full GC가 잦아진다. 원인을 거슬러 올라가면 앞의 할당률과 Survivor 크기가 나온다.

조기 승격은 어떻게 알아볼까? GC 로그에서 Young GC마다 Old가 얼마나 늘었는지 본다. Old GC 뒤에 그 대부분이 회수되면 조기 승격이다.

Young을 키우면 Young GC 시간도 늘어날까? 반드시 그렇지는 않다. Young GC 비용은 산 객체 수에 비례한다. 다만 경우에 따라 멈춤이 길어질 수 있어서 키운 뒤에 다시 잰다.

### 작은 힙에 Serial GC를 명시한 설정은 말이 될까?

Serial GC는 GC 스레드 하나로 Young과 Old(SerialOld)를 STW 수집하는 가장 단순한 수집기다. Parallel GC는 Young과 Old 모두 여러 스레드로 STW 수집하는 처리량 우선 수집기다.

Parallel은 GC에 쓰는 시간 총량을 줄이지만, 멈추는 동안 애플리케이션은 완전히 멈춘다. 힙이 크면 Old 수집 멈춤이 길다. 로컬 값은 `ParallelGCThreads=10`(12코어 기준)이다. Serial은 GC 스레드를 조율하는 비용과 쓰기 장벽 비용이 가장 적다. 그래서 작은 힙과 적은 CPU에서는 합리적이다. JVM도 서버급이 아닌 머신(대략 CPU 2개 미만 또는 메모리 1792MB 미만)에서는 Serial을 자동으로 고른다. 이 기준은 HotSpot 소스에 근거한 것이고 출력으로는 확인하지 못했다.

앞의 커머스 서비스가 이 경우다. 운영 설정이 `-XX:+UseSerialGC`, 힙이 약 980MB다.

이 선택이 맞는지는 어떻게 판단할까? `-Xlog:gc`로 Young과 Full 멈춤 시간을 재서 목표 p99와 비교한다. 힙이 커지면 Old 멈춤이 비례해서 길어진다는 점은 기억해 둔다.

왜 G1이 아니라 Serial을 명시했을까? 5장의 Remembered Set이 실마리다. 그 판단이 그 서비스에서도 맞았는지는 GC 로그로 따로 재 봐야 한다.

Parallel GC는 어디에 맞을까? 지연이 중요한 API보다는 배치다. 1장의 처리량과 지연 가운데 처리량을 고른 수집기다.

## 5장. 멈춤을 줄이면 무엇을 내줄까

### 멈춤도 짧고 처리량도 높은 GC는 왜 없을까?

멈춤을 줄이려면 애플리케이션과 동시에 수집해야 하고, 그 대가로 장벽 비용과 GC 스레드 CPU를 더 써서 처리량이 준다. GC를 고르는 일은 멈춤 시간, 처리량, 메모리 가운데 무엇을 내줄지 고르는 일이다. safepoint는 JVM이 모든 애플리케이션 스레드를 멈춰 놓고 힙 상태를 안전하게 볼 수 있는 지점이다.

STW 수집기는 safepoint에서 멈춘 채로 일을 다 한다. 동시 수집기는 safepoint에서 하는 일을 줄이고 나머지를 애플리케이션과 같이 돌린다. 같이 돌리는 동안 애플리케이션이 참조를 바꾸니, 그걸 따라잡는 장벽이 필요하다. 이 장벽이 처리량을 깎는다.

| 수집기 | 멈춤 방식 | 이 노트에서 본 특징 |
| --- | --- | --- |
| Serial | STW, GC 스레드 1개 | 조율과 장벽 비용이 가장 적다. 작은 힙과 적은 CPU에 맞다 |
| Parallel | STW, 여러 스레드 | 처리량 우선. 힙이 크면 Old 멈춤이 길다 |
| G1 | 일부 단계 concurrent | region 단위 수집, `MaxGCPauseMillis=200` 목표 |
| Shenandoah | 이동까지 concurrent | 멈춤이 힙 크기와 거의 무관. Oracle 빌드에는 없다 |
| ZGC | 마킹과 이동 대부분 concurrent | colored pointer와 load barrier. JDK 23부터 세대별이 기본 |
| Epsilon | 회수하지 않음 | 기준선 측정용. 힙이 차면 바로 OOM |

safepoint에서 스레드는 바로 멈출까? 아니다. 메서드 반환이나 루프 back-edge 같은 다음 safepoint 확인 위치까지 가서 멈춘다. 이 도달 시간(time to safepoint)이 길면 멈춤도 길어진다. `-Xlog:safepoint`로 각 safepoint의 도달 시간과 멈춤 시간을 본다.

GC 말고도 safepoint를 쓸까? 쓴다. 역최적화와 일부 진단 작업이 safepoint를 쓴다.

counted loop는 왜 safepoint를 늦출까? 확인 위치가 back-edge에 있는데, JIT이 반복 횟수가 정해진 루프에서는 그 확인을 뺄 수 있다는 정도로만 이해했다. 정확한 조건은 아직 출력으로 확인하지 못했다.

수집기 비교는 어떻게 할까? 같은 부하에서 수집기만 바꿔 p99와 처리량, CPU 사용률을 비교한다.

### 애플리케이션이 도는 동안 어떻게 마킹할까?

Tri-color marking은 객체를 흰색(미방문), 회색(방문했지만 자식 미처리), 검은색(자식까지 처리)으로 칠하며 마킹하는 방식이다. SATB(Snapshot-At-The-Beginning)는 마킹을 시작한 시점에 살아 있던 객체를 모두 살아 있는 것으로 취급하는 방식이다.

마킹 중에 애플리케이션이 참조를 바꾸면, 검은 객체가 흰 객체를 가리키는 동시에 회색에서 그 흰 객체로 가는 경로가 끊길 수 있다. 그러면 살아 있는 객체를 놓친다. 쓰기 장벽으로 이 경우를 막는다. SATB는 참조가 덮어쓰이기 전의 옛 값을 쓰기 장벽이 기록해 둬서 놓치지 않게 한다. G1이 이 방식을 쓴다.

SATB는 무엇을 대가로 낼까? 마킹 중에 죽은 객체가 다음 주기까지 남는다(floating garbage).

SATB 말고 다른 방식은? incremental update가 있다. 두 방식이 이 문제를 어떻게 다르게 막는지는 아직 정리하지 못했다.

### G1은 힙을 어떻게 나눠서 쓰레기가 많은 곳부터 치울까?

G1은 힙을 같은 크기의 region으로 나누고, region마다 Eden, Survivor, Old, Humongous 역할을 맡긴다. Mixed collection은 Young region 전체와, 동시 마킹으로 쓰레기가 많다고 확인된 일부 Old region을 함께 수집하는 GC다. `MaxGCPauseMillis`는 G1이 지키려는 멈춤 목표다.

역할이 고정된 연속 영역이 아니어서 쓰레기가 많은 region부터 골라 수집할 수 있다. 이름(Garbage First)이 여기서 왔다. Old 전체를 한 번에 수집하지 않고, 목표 멈춤 시간 안에 들어갈 만큼만 나눠 수집한다. 동시 마킹은 힙 점유율이 IHOP을 넘으면 시작한다.

| 플래그 | 로컬 값 | 메모 |
| --- | --- | --- |
| `G1HeapRegionSize` | 8388608 (8MB) | ergonomic, 힙 크기로 정해진다 |
| `InitiatingHeapOccupancyPercent` | 45 | 동시 마킹 시작 점유율 |
| `MaxGCPauseMillis` | 200 | 보장이 아니라 목표 |

mixed GC는 로그에서 어떻게 보일까? `Pause Young (Mixed)`로 찍힌다.

목표 멈춤을 10ms로 낮추면 좋아질까? 한 번에 수집하는 region이 줄어 GC가 더 자주 돈다. 처리량이 떨어지고, 결국 할당 속도를 못 따라가면 Full GC가 난다.

G1에서도 Full GC가 날까? 난다. 동시 수집이 할당 속도를 못 따라가 공간이 부족해지면 전체 힙을 STW로 수집한다. JDK 10부터 Full GC도 병렬로 돌지만 여전히 긴 멈춤이다. 로그에서 `Pause Full`과 원인(`Allocation Failure`, `G1 Humongous Allocation`)을 찾는다.

### region 하나만 수집할 때 다른 region에서 오는 참조는 어떻게 알까?

Remembered Set(RSet)은 region마다 "외부에서 나를 가리키는 위치"를 기록한 집합이다. G1은 region을 수집할 때 RSet을 루트처럼 쓴다. Humongous object는 region 크기의 절반 이상인 객체로, 연속된 region에 바로 Old처럼 할당된다.

4장의 card table을 일반화한 구조다. card table이 Old에서 Young으로 가는 참조만 기록했다면, RSet은 region 사이의 참조를 기록한다. 대가로 메모리와 쓰기 장벽 비용이 Parallel이나 Serial보다 크다. 작은 힙에서는 이 고정 비용이 상대적으로 커서 Serial보다 불리할 수 있다. 4장 끝에서 남긴 "왜 Serial을 명시했을까?"에 꺼낼 수 있는 근거가 이것이다.

큰 배열은 G1에서 왜 문제가 될까? humongous로 잡히면 Young에서 싸게 죽을 기회가 없다. 연속 region을 못 구하면 Full GC가 날 수 있다.

로컬에서는 몇 바이트부터 humongous일까? region이 8MB이니 4MB 이상인 객체다. 로그의 `Humongous regions` 수를 본다.

### 객체를 옮기는 중에도 애플리케이션을 멈추지 않으려면?

Forwarding pointer(Brooks pointer)는 객체마다 "현재 사본이 어디 있는지" 가리키는 포인터를 두고, 접근할 때 그 포인터를 따라가게 하는 방식이다. Shenandoah는 객체 이동(evacuation)까지 애플리케이션과 동시에 하는 수집기다. ZGC는 참조 포인터의 일부 비트에 GC 상태(색)를 넣고, 참조를 읽을 때 load barrier가 그 비트를 검사해 필요하면 고친다.

마킹을 동시에 해도 이동(compacting, evacuating)이 STW면 멈춤은 힙 크기에 따라 늘어난다. 이동까지 동시에 하려면 옮기는 도중의 객체에 접근하는 경우를 처리해야 한다. Brooks pointer는 옮기기 전에는 자기 자신을, 옮긴 뒤에는 새 사본을 가리킨다. 초기 Shenandoah가 이 방식을 썼고, 나중에 load reference barrier 방식으로 바뀌었다. ZGC는 포인터 자체에 표시를 넣어 읽는 순간 고친다. 둘 다 장벽이 늘어나는 만큼 처리량을 내준다.

Brooks pointer의 비용은? 객체마다 추가 공간과 간접 참조 비용이 든다.

ZGC는 지금 세대별일까? 그렇다. JDK 21에 세대별 ZGC가 추가됐고(JEP 439), JDK 23에서 기본 모드가 됐으며(JEP 474), JDK 24에서 비세대 모드가 제거됐다(JEP 490). 4장의 약한 세대 가설을 이용해 Young을 자주 수집하니 할당률이 높은 앱에서 효율이 좋아진다.

ZGC는 STW로 무엇을 남길까? 루트 처리 정도만 남긴다. 마킹과 이동은 거의 모두 동시에 한다.

### 이제 쓰지 않거나 특별한 목적으로만 쓰는 수집기는?

CMS는 동시 마크 스윕 수집기였다. compaction이 없어 단편화가 쌓이고 유지 비용이 커서 JDK 14에서 제거됐다(JEP 363). Epsilon은 메모리를 할당만 하고 회수하지 않는 수집기다(JEP 318, JDK 11). OpenJ9의 Balanced 같은 수집기는 NUMA 구조에서 region을 노드별로 배치해 원격 메모리 접근을 줄인다.

CMS가 사라진 이유를 거꾸로 보면, Shenandoah와 ZGC가 이동까지 동시에 하려고 한 이유가 보인다. sweep만 해서는 단편화가 남는다. 4장 첫머리의 Mark & Sweep에서 compacting이 따로 필요하다고 적은 그대로다.

아무것도 안 하는 GC는 어디에 쓸까? GC 비용을 0으로 만든 기준선 측정, 수명이 아주 짧은 작업, 할당 압력 테스트다. 힙이 차면 바로 OOM이다.

NUMA는 왜 GC에 중요할까? CPU 소켓마다 가까운 메모리가 따로 있어서 먼 메모리 접근이 느리다. 내 노트북에서는 `UseNUMA=false`(ergonomic)로 꺼져 있다.

---

정리하는 내내 한 질문이 남았다. 3장에서 미뤄 둔 루프 하나만 도는 `main`이다. 딱 한 번 호출되는데 언제 컴파일될까? 책을 덮고 직접 돌려 봤다. [3편](/books/keyword-study/03-jit-hardware/)은 그 출력에서 시작한다.

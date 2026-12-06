---
title: "성능 키워드 방어집 2편: JVM과 GC"
description: "ClassNotFoundException과 NoClassDefFoundError는 왜 하나는 Exception이고 하나는 Error일까? 『Optimizing Cloud Native Java』 3장부터 5장까지의 키워드 50개를 면접관의 꼬리질문 순서로 답한다."
date: 2026-12-07
update: 2026-12-07
tags:
  - 독서
  - JVM
  - GC
  - 면접
---

[1편](/books/optimizing-java/keywords-01-performance/)에서 지원자는 p99와 coordinated omission까지 버텼다. 면접관은 지연 분포의 긴 꼬리를 만든 원인으로 GC 멈춤을 꼽더니 질문의 방향을 바꿨다. 이제부터는 JVM 안이다.

1편처럼 면접 장면은 가상이고, 굵은 문장이 30초 안에 꺼낼 첫 답이다. "로컬에서 확인한 값"이라고 적은 플래그는 내 노트북의 Temurin 25.0.4.1에서 `-XX:+PrintFlagsFinal`로 출력한 값이다.

## 3화. 로컬에서는 되는데 운영에서 ClassNotFoundException이 났다

면접관의 첫 질문은 장애 상황이었다. 지원자는 "의존성이 빠졌겠죠"라고 답했다가 바로 "그걸 어떻게 확인하는데요?"를 들었다. 3장은 JVM이 클래스를 찾고, 읽고, 실행하는 구조를 다룬다.

### 클래스로더 체인

> 면접관: "클래스로더가 어떻게 동작해요? ClassNotFoundException 나면 뭘 의심해요?"

**Bootstrap → Platform(자바 9 이전에는 Extension) → Application 순서이고, 클래스 요청을 받으면 먼저 부모에게 위임해서 부모가 못 찾을 때만 자기가 찾습니다.**

부모 위임 덕분에 애플리케이션이 `java.lang.String` 같은 핵심 클래스를 바꿔치기하지 못한다. 셋 다 못 찾으면 `ClassNotFoundException`이다. 로컬에서 되고 운영에서 안 되면 빌드 산출물과 운영 classpath가 다르다고 의심한다.

확인은 로딩 로그로 한다. `-Xlog:class+load=info`(또는 `-verbose:class`)를 켜면 어떤 클래스를 어느 jar에서 읽었는지 한 줄씩 찍힌다.

```text
[class,load] com.foo.Bar source: file:/app/lib/foo.jar
```

꼬리질문: "ClassNotFoundException과 NoClassDefFoundError는 어떻게 달라요?"

### ClassNotFoundException과 NoClassDefFoundError

> 면접관: "둘이 뭐가 달라요? 왜 하나는 Exception이고 하나는 Error예요?"

**CNFE는 이름으로 클래스를 동적으로 찾다가(`Class.forName`) 못 찾은 것이고, NCDFE는 컴파일 때는 있던 클래스를 실행 중 링크하다가 못 쓰게 된 것입니다.**

CNFE는 코드가 예상하고 잡을 수 있는 상황이라 Exception이다. NCDFE는 빌드 시점에 있던 클래스가 실행 시점에 없거나 초기화에 실패한 경우라서, 환경이 깨진 상태로 보고 Error로 던진다.

함정이 하나 있다. static 초기화 블록이 예외를 던지면 처음에는 `ExceptionInInitializerError`가 나고, 그 뒤로 같은 클래스에 접근할 때마다 NCDFE가 난다. 그래서 NCDFE를 보면 스택트레이스 위쪽에서 최초의 `ExceptionInInitializerError`부터 찾는다.

꼬리질문: "NCDFE만 로그에 있고 원인이 안 보이면 어디를 봐요?"

### 상수 풀 (Constant Pool)

> 면접관: "상수 풀이 뭐예요?"

**클래스 파일 안의 상수 테이블로, 문자열 리터럴과 클래스, 메서드, 필드 참조를 번호(#n)로 담고 바이트코드는 그 번호로 참조합니다.**

바이트코드에 이름을 직접 쓰지 않고 번호로 가리키게 해서 클래스 파일이 작아진다. 실행 중에 그 심볼 참조를 실제 주소로 바꾸는 단계가 resolution이다. `javap -v Foo.class`의 `Constant pool:` 섹션에서 `#7 = Methodref #8.#9`, 바이트코드에서 `ldc #13` 같은 줄을 볼 수 있다. Hello World 한 줄로 상수 풀을 따라간 과정은 [상수 풀 글](/backend/java/constant-pool/)에 따로 적었다.

꼬리질문: "`(II)I`는 뭘 뜻하죠?" 메서드 디스크립터다. int 2개를 받고 int를 반환한다.

### javap -v

> 면접관: "javap -v는 언제 써요?"

**빌드 산출물의 바이트코드와 상수 풀을 직접 확인할 때 씁니다.**

소스가 아니라 산출물로 "이 코드가 실제로 어떻게 컴파일됐나"를 본다. Kotlin의 숨은 할당, 람다가 invokedynamic으로 바뀌었는지, 클래스 파일 버전(major version 69가 Java 25)을 확인할 수 있다.

```bash
javap -v -p build/classes/kotlin/main/.../Foo.class
```

꼬리질문: "Kotlin data class를 javap로 보면 뭐가 생겨 있어요?"

### 스택 기반 머신

> 면접관: "JVM이 스택 기반이라는 게 무슨 뜻이에요?"

**바이트코드 명령이 레지스터가 아니라 피연산자 스택에 값을 넣고 꺼내며 계산한다는 뜻입니다.**

`a + b`는 `iload_1, iload_2, iadd`가 된다. 레지스터 개수를 가정하지 않으니 어떤 CPU에서도 같은 바이트코드가 돈다. 실제 레지스터 배정은 JIT이 맡는다. `javap -c`로 메서드의 load, store, add 순서를 보면 된다. 피연산자 스택에 값이 쌓이는 모습은 [3장 글](/books/optimizing-java/chapter-03-jvm/)의 그림으로 확인할 수 있다.

꼬리질문: "스택 기반이면 느리지 않아요?" JIT이 레지스터를 쓰는 기계어로 바꾼다.

### 바이트코드 인터프리터

> 면접관: "인터프리터는 어떻게 바이트코드를 실행해요?"

**바이트코드를 한 명령씩 읽어 해당 동작을 수행하는 루프입니다. HotSpot은 템플릿 인터프리터를 씁니다.**

시작이 빠르고 컴파일 비용이 없지만, 명령마다 해석 비용이 들어 느리다. 그래서 자주 쓰는 코드만 JIT으로 넘긴다. `-Xint`로 인터프리터만 쓰게 하고 실행 시간을 비교해 볼 수 있다.

### HotSpot

> 면접관: "HotSpot 이름은 왜 HotSpot이에요?"

**자주 실행되는 코드(핫스팟)를 찾아 그 부분만 집중적으로 컴파일하는 JVM이라서입니다.**

전부 미리 컴파일하는 대신 실행 중에 프로파일을 모으고, 중요한 곳에만 비싼 최적화를 쓴다.

### JIT 컴파일 단위

> 면접관: "JIT은 뭘 단위로 컴파일해요? AOT랑 뭐가 달라요?"

**메서드 단위로 컴파일하고, 오래 도는 루프는 OSR(On-Stack Replacement)로 실행 중에 교체합니다.**

AOT는 실행 전에 컴파일해서 시작이 빠르다. 대신 실행 중 프로파일이 없어 투기적 최적화가 약하고, 대상 CPU를 넓게 가정해야 하고, 리플렉션과 동적 로딩에 제약이 있다.

JIT은 워밍업 동안 인터프리터와 C1이 메서드별 MethodData에 카운터를 쌓는다. 호출 지점마다 실제로 들어온 receiver 클래스(최대 2개, 로컬에서 확인한 `TypeProfileWidth=2`), 분기마다 taken과 not-taken 횟수, null이 온 적이 있는지를 기록한다. C2는 이 카운터를 근거로 "여기엔 항상 이 클래스만 온다"고 가정해 인라이닝하고, 한 번도 안 탄 분기는 아예 컴파일하지 않는다. 짧게 뜨고 끝나는 서버리스나 배치라면 AOT가 유리하다.

`-XX:+PrintCompilation` 출력에서 `%` 표시가 OSR 컴파일이다.

꼬리질문: "루프 하나만 도는 main 메서드는 언제 컴파일돼요?" 지원자는 여기서 대답을 못 했다. 이 질문은 [3편](/books/optimizing-java/keywords-03-jit-hardware/)에서 직접 돌려 본 출력으로 답한다.

### JVM 메모리 구조

> 면접관: "JVM 메모리 구조를 말해 보세요. GC는 어디서 일어나요?"

**힙(객체, 모든 스레드 공유), 스레드별 스택(프레임, 지역 변수), 메타스페이스(클래스 메타데이터, 네이티브 메모리)로 나뉩니다. GC의 주 대상은 힙입니다.**

메타스페이스도 정리된다. 클래스 로더가 수거되면 그 로더가 올린 클래스가 언로드되면서 메타스페이스가 줄어든다. 조건이 붙은 GC다. 이 밖에 코드 캐시, 스레드 스택, 다이렉트 버퍼가 힙 밖 메모리다.

컨테이너 메모리 한도를 정할 때 이 구분이 바로 숫자가 된다. 1편에서 본 커머스 서비스의 운영 설정은 컨테이너 `mem_limit`이 1400m이고 힙이 그 70%다.

![컨테이너 한도 1400m 가운데 힙이 70%인 980m를 쓰고, 남은 420m에 메타스페이스, 코드 캐시, 200개가 넘는 스레드 스택, GC 자료구조가 들어간다.](./container-memory.svg)

힙 980m를 빼고 남은 420m에 메타스페이스, 코드 캐시, 200개가 넘는 스레드 스택, GC 자료구조가 모두 들어가야 한다. 영역별 크기는 `-XX:NativeMemoryTracking=summary`를 켠 상태에서 `jcmd <pid> VM.native_memory summary`로 본다.

꼬리질문: "메타스페이스 OOM은 언제 나요?"

### JMM (Java Memory Model)

> 면접관: "JMM이 왜 필요해요?"

**멀티스레드에서 한 스레드의 쓰기가 다른 스레드에 언제 보이는지를 happens-before 규칙으로 정한 명세입니다.**

CPU와 컴파일러는 성능을 위해 명령을 재배치하고 값을 캐시에 둔다. JMM은 volatile, synchronized, final 같은 규칙으로 "이 경우엔 반드시 보인다"를 보장한다. 재배치 결과는 jcstress로 직접 관찰할 수 있다. 하드웨어 쪽 사정은 3편의 하드웨어 메모리 모델에서 이어진다.

꼬리질문: "volatile은 원자성도 보장해요?" 아니다. 가시성과 순서만 보장한다.

### 자바 스레드와 OS 스레드

> 면접관: "자바 스레드랑 OS 스레드는 어떤 관계예요?"

**플랫폼 스레드는 OS 스레드와 1:1로 대응합니다.**

스케줄링은 OS가 하고, 스레드마다 스택 메모리를 잡는다. 로컬에서 확인한 `ThreadStackSize`는 2048(KB, macOS aarch64)이다. Linux x64 기본값은 1MB로 알려져 있지만 직접 확인하지는 못했다. 스레드 하나가 이만큼 예약하니 수만 개를 만들기 어렵다. 앞의 컨테이너에서 스레드 스택이 비힙 420m을 나눠 쓰는 항목에 들어간 이유다.

꼬리질문: "스레드를 1만 개 만들면 무슨 일이 생겨요?"

### 가상 스레드 (Virtual Thread)

> 면접관: "가상 스레드는 뭐가 달라요?"

**JVM이 스케줄하는 가벼운 스레드로, 적은 수의 캐리어(플랫폼) 스레드 위에 올라탔다 내렸다 합니다.**

블로킹 I/O를 만나면 캐리어에서 내려와 캐리어를 다른 가상 스레드에 넘긴다. 그래서 I/O 대기가 많은 서버에서 스레드 수 제한이 사라진다. JDK 21(JEP 444)에서 정식 기능이 됐고, JDK 24(JEP 491)에서 synchronized 안에서 캐리어에 고정되는(pinning) 문제가 해결됐다. 고정 여부는 JFR의 `jdk.VirtualThreadPinned` 이벤트로 본다.

CPU 바운드 작업은 빨라지지 않는다. 그리고 스레드 수 제한이 사라지면 DB 커넥션 풀 같은 하위 자원이 새 병목이 된다.

꼬리질문: "가상 스레드 쓰면 Hikari 풀 10은 어떻게 되죠?" 1편의 용량 계산으로 돌아가면, 스레드가 몇 개든 DB 구간은 여전히 커넥션 10개가 상한이다.

### JMX, VisualVM, jstat

> 면접관: "JVM 상태는 뭘로 봐요?"

**JMX는 JVM 내부 지표를 MBean으로 노출하는 표준이고, VisualVM은 그걸 보여 주는 GUI, jstat은 GC와 클래스 로딩 통계를 주기적으로 찍는 명령줄 도구입니다.**

운영 중인 JVM을 멈추지 않고 들여다보는 통로다. `jstat -gcutil <pid> 1000`은 1초마다 S0, S1, E, O, M 사용률(%)과 YGC, FGC 횟수를 출력한다.

### Attach API와 Java Agent

> 면접관: "APM은 코드 수정 없이 어떻게 붙어요?"

**`-javaagent`로 붙이면 main 전에 `premain`이 실행되고, `ClassFileTransformer`로 클래스가 로드될 때 바이트코드를 고쳐 계측 코드를 넣습니다.**

Attach API를 쓰면 이미 돌고 있는 JVM에도 `agentmain`으로 붙을 수 있다. Datadog 같은 APM이 이 방식이다. 붙어 있는지는 `jcmd <pid> VM.flags`나 시작 로그에서 `-javaagent`를 찾아 확인한다. 에이전트는 클래스 로딩 시간과 메모리를 늘리니 시작 시간을 잴 때 함께 반영해야 한다.

꼬리질문: "premain과 main은 어떤 순서로, 어느 클래스로더에서 실행돼요?"

### Oracle JDK와 OpenJDK

> 면접관: "Oracle JDK랑 OpenJDK는 뭐가 달라요?"

**같은 OpenJDK 소스에서 빌드하고, 차이는 라이선스와 지원 정책입니다.**

Temurin, Corretto 같은 배포판도 같은 소스를 빌드해서 TCK 인증을 받는다. 일부 기능은 배포판마다 포함 여부가 다르다. 예를 들어 Oracle 빌드에는 Shenandoah가 없다. 어떤 배포판인지는 `java -version` 출력의 vendor 문자열로 본다.

꼬리질문: "우리 팀은 왜 Temurin이나 Corretto를 골랐어요?"

### LTS와 릴리스 주기

> 면접관: "자바 버전은 어떻게 나와요?"

**6개월마다 기능 릴리스가 나오고, 그중 2년마다 LTS가 나옵니다(8, 11, 17, 21, 25).**

운영은 보통 LTS를 쓴다. 앞의 커머스 서비스도 JDK 25 LTS다. 내 노트북의 출력은 이렇다.

```text
openjdk version "25.0.4.1" 2026-08-18 LTS
```

### GraalVM

> 면접관: "GraalVM이 뭐예요?"

**자바로 작성된 Graal JIT 컴파일러와, 자바 앱을 네이티브 실행 파일로 만드는 Native Image를 포함한 JDK 배포판입니다.**

Native Image는 닫힌 세계(closed world)를 가정하고 빌드 시점에 도달 가능한 코드만 컴파일한다. 그래서 시작이 빠르고 메모리를 적게 쓴다. 대신 리플렉션과 동적 프록시는 설정이 필요하고, 최고 성능(peak)은 C2 JIT보다 낮을 수 있다.

### JNI

> 면접관: "JNI 호출은 왜 비싸요?"

**자바와 네이티브 코드 사이를 오가며 스레드 상태 전환과 인자 변환이 필요하고, JIT이 네이티브 코드 안을 인라이닝하지 못해서입니다.**

JDK 22에서 정식 기능이 된 FFM API(Foreign Function & Memory)가 JNI의 대안이다.

## 4화. 이 객체는 언제 Old로 가요?

면접관이 화이트보드에 요청 처리용 DTO 하나와 Spring 싱글톤 빈 하나를 그렸다. "둘 다 힙에 있죠. 어느 게 언제 Old로 가요?" 지원자는 "많이 쓰이는 쪽이요"라고 답했다가 틀렸다. 4장은 GC의 기본 동작과 세대별 힙이다.

### Mark & Sweep

> 면접관: "GC는 기본적으로 어떻게 동작해요?"

**GC 루트에서 참조를 따라가며 살아 있는 객체에 표시(mark)하고, 표시 안 된 객체를 회수(sweep)합니다.**

죽은 객체를 찾는 게 아니라 산 객체를 찾는 방식이라, 비용이 산 객체 수에 비례한다. 단계별 시간은 `-Xlog:gc*`로 본다. sweep만 하면 메모리가 조각난다. 그래서 compacting이나 evacuating이 필요하다.

꼬리질문: "산 객체에 비례한다는 게 Young GC에 왜 유리해요?"

### GC 용어 일곱 개

> 면접관: "STW, concurrent, parallel 차이를 말해 보세요."

**STW는 애플리케이션 스레드를 모두 멈추는 것, Concurrent는 애플리케이션과 동시에 GC가 진행되는 것, Parallel은 GC 작업을 여러 스레드가 나누는 것입니다. Exact는 힙의 값이 포인터인지 정확히 아는 것, Moving은 객체를 옮기는 것, Compacting은 살아 있는 객체를 한쪽으로 모으는 것, Evacuating은 다른 영역으로 복사해 내보내는 것입니다.**

Parallel과 Concurrent는 서로 다른 축이다. Parallel GC는 여러 스레드를 쓰지만 STW이고, G1은 일부 단계를 concurrent로 한다.

꼬리질문: "Parallel이면서 STW인 GC가 있어요?" 있다. 이름부터 Parallel GC다.

### GC 루트

> 면접관: "GC 루트가 뭐예요?"

**힙 밖에서 힙 객체를 가리키는 시작점입니다. 스레드 스택의 지역 변수, static 필드, JNI 참조 등이 해당합니다.**

루트에서 닿지 않는 객체는 참조할 방법이 없으니 죽은 것으로 본다. 누수를 찾을 때는 `jcmd <pid> GC.heap_dump`로 힙 덤프를 뜨고, 의심 객체의 "path to GC roots"를 따라간다.

꼬리질문: "static 컬렉션에 계속 넣으면 왜 누수가 되죠?"

### mark word와 klass word

> 면접관: "객체 헤더에는 뭐가 들어 있어요?"

**mark word(해시코드, 락 상태, GC age)와 klass word(클래스 메타데이터를 가리키는 포인터)입니다.**

klass word로 vtable에 접근해 가상 메서드를 디스패치한다. 64비트에서 압축 클래스 포인터를 쓰면 헤더가 12바이트이고, 정렬하고 나면 최소 객체 크기는 16바이트다. 헤더와 필드 배치는 JOL의 `ClassLayout.parseClass(Foo.class).toPrintable()`로 출력해 본다.

JDK 25에는 헤더를 8바이트로 줄이는 Compact Object Headers(JEP 519)가 있다. 로컬에서 확인하니 기본값은 `UseCompactObjectHeaders=false`, 꺼져 있다.

꼬리질문: "승격 기준인 age는 헤더 어디에 저장돼요?" 조금 뒤의 승격 기준에서 답한다.

### Compressed oops

> 면접관: "64비트인데 참조가 4바이트인 이유는요?"

**힙이 약 32GB 이하이면 참조를 8바이트 정렬 기준 오프셋 32비트로 저장하고, 쓸 때 3비트 시프트해 주소를 복원합니다.**

참조 크기가 절반이 되니 캐시에 더 많이 담긴다. 힙을 32GB 넘게 잡으면 압축이 꺼져서 오히려 담을 수 있는 객체가 줄 수 있다. 로컬에서는 `UseCompressedOops=true`이고 `{ergonomic}`, 즉 JVM이 힙 크기를 보고 켠 값이다.

꼬리질문: "힙 31GB와 33GB 중 뭐가 나아요?"

### 할당률 (Allocation rate)

> 면접관: "할당률이 왜 중요해요?"

**초당 새로 할당하는 바이트 양이고, Young GC 빈도를 직접 결정합니다.**

Eden 크기가 그대로인데 할당률이 2배가 되면 Young GC도 2배 자주 일어난다. GC가 자주 돌면 객체가 나이를 빨리 먹어 조기 승격도 늘어난다. GC 로그에서 Young GC 사이에 Eden이 늘어난 양을 간격으로 나누면 MB/s가 나오고, 어디서 할당하는지는 JFR의 allocation 이벤트로 찾는다.

꼬리질문: "할당률을 줄이는 코드 수준 방법은요?"

### 약한 세대 가설 (Weak generational hypothesis)

> 면접관: "세대별 GC는 무슨 가정에 기대요?"

**대부분의 객체는 금방 죽고, 오래된 객체가 젊은 객체를 참조하는 경우는 드물다는 가정입니다.**

그래서 젊은 객체만 자주, 싸게 수집하고 오래된 영역은 드물게 수집한다. 화이트보드의 DTO는 요청이 끝나면 죽어서 Young에서 회수된다. GC 로그에서 Young GC 뒤에 살아남는 비율이 낮으면 가설이 맞는 상태다. 캐시처럼 중간 수명 객체가 많으면 가설이 깨지고 조기 승격과 Old GC가 늘어난다.

꼬리질문: "Old에서 Young을 가리키는 참조가 드물다는 가정이 깨지면 무슨 비용이 생겨요?" 답은 card table에 있다.

### TLAB

> 면접관: "TLAB이 뭐예요? TLB랑 다르죠?"

**스레드마다 Eden 일부를 미리 떼어 준 할당 버퍼로, 스레드가 락 없이 포인터만 옮겨(bump-the-pointer) 객체를 할당하게 합니다.**

모든 스레드가 Eden 하나에 할당하면 동기화가 필요하다. TLAB 덕분에 대부분의 할당은 포인터 덧셈 한 번으로 끝난다. TLB는 CPU의 주소 변환 캐시로 전혀 다른 것이다(3편). 관찰은 `-Xlog:gc+tlab=debug`와 JFR의 `ObjectAllocationInNewTLAB`, `ObjectAllocationOutsideTLAB` 이벤트로 한다.

꼬리질문: "TLAB 밖 할당은 언제 일어나요?"

### Hemispheric(Semi-space) 수집

> 면접관: "Survivor가 왜 두 개예요?"

**공간 두 개 중 하나만 쓰다가, GC 때 살아 있는 객체만 다른 쪽으로 복사하고 원래 쪽은 통째로 비우는 방식이라서입니다.**

복사하면서 저절로 압축되고, 비용은 산 객체에만 비례한다. 대가로 공간 절반이 항상 비어 있어야 한다. 로컬 기본값은 `SurvivorRatio=8`이고, Eden과 두 Survivor의 비율이 8:1:1이라는 뜻이다.

### Eden, Survivor, Tenured

> 면접관: "객체는 어떤 경로로 Old까지 가요?"

**Eden에 할당되고, Young GC에서 살아남으면 Survivor로 복사되고, Survivor 사이를 오가며 GC 생존 횟수(age)가 쌓이면 Tenured(Old)로 승격됩니다.**

![Eden, Survivor 두 개, Old의 크기 비율과 객체가 옮겨 가는 경로. Eden과 Survivor는 8:1:1이다. Young GC 때 Eden과 사용 중인 Survivor의 산 객체가 빈 Survivor로 복사되며 age가 1씩 늘고, age가 임계값(최대 15)에 닿거나 Survivor가 넘치면 Old로 승격된다.](./heap-generations.svg)

로컬 기본값은 `MaxTenuringThreshold=15`, `TargetSurvivorRatio=50`이다. age별 분포는 `-Xlog:gc+age=trace`로 본다.

### 승격 기준 (age)

> 면접관: "객체는 언제 Old로 가요? 많이 쓰이면 가요?"

**아니요. 참조 빈도가 아니라 GC를 몇 번 살아남았는지(age)로 결정합니다. 기본 최대 15이고, Survivor가 넘치면 age와 무관하게 일찍 승격됩니다.**

지원자가 화이트보드 앞에서 틀린 답이 이 대목이다. age는 mark word에 4비트로 저장되어서 최대 15다. Survivor 사용량이 `TargetSurvivorRatio`를 넘으면 JVM이 임계값을 동적으로 낮춘다. `-Xlog:gc+age=trace` 출력의 "Desired survivor size ... new threshold N" 줄에서 낮아진 임계값이 보인다.

꼬리질문: "Spring 싱글톤 빈은 언제 Old로 가요?" 많이 쓰여서가 아니라, 애플리케이션 내내 참조가 살아 있어 GC를 계속 살아남기 때문에 간다.

### Card table

> 면접관: "Young GC는 Old를 다 안 보는데 어떻게 정확해요?"

**Old 영역을 512바이트 카드로 나눈 표를 두고, Old 객체에 참조를 쓸 때 쓰기 장벽이 해당 카드를 dirty로 표시합니다. Young GC는 GC 루트와 dirty 카드만 추가로 훑습니다.**

![Old 영역이 512바이트 카드로 나뉘어 있다. Old 객체의 필드에 Young 객체 참조를 쓰면 쓰기 장벽이 그 카드를 dirty로 표시한다. Young GC는 GC 루트와 dirty 카드 한 장만 훑고 나머지 Old는 건너뛴다.](./card-table.svg)

로컬 기본값은 `GCCardSizeInBytes=512`다. Old에서 Young을 가리키는 참조가 드물다는 가정 덕분에 dirty 카드가 적다. 이 표시 비용이 쓰기 장벽(write barrier)이다. Old 객체가 Young 객체를 자주 가리키면 dirty 카드가 늘어서 Young GC가 느려진다. 약한 세대 가설의 꼬리질문에 대한 답이 이것이다.

꼬리질문: "쓰기 장벽은 모든 참조 쓰기에 붙어요? 비용은?"

### 조기 승격 (Premature promotion)

> 면접관: "조기 승격이 왜 문제예요?"

**곧 죽을 객체가 Survivor가 작거나 GC가 너무 잦아서 Old로 넘어가는 현상입니다.**

Old에서 죽은 객체는 비싼 Old GC나 Full GC로만 회수된다. Old가 빨리 차서 Full GC 빈도가 늘어난다. GC 로그에서 Young GC마다 Old가 얼마나 늘었는지 보고, Old GC 뒤에 그 대부분이 회수되면 조기 승격이다. Young을 키우면 Young GC 멈춤이 길어질 수 있다.

꼬리질문: "Young을 키우면 Young GC 시간도 늘어나요?" 반드시 그렇지는 않다. Young GC 비용은 산 객체 수에 비례한다.

### Parallel GC

> 면접관: "Parallel GC의 특징은요?"

**Young과 Old 모두 여러 스레드로 STW 수집하는 처리량 우선 수집기입니다.**

GC에 쓰는 시간 총량은 줄지만, 멈추는 동안 애플리케이션은 완전히 멈춘다. 힙이 크면 Old 수집 멈춤이 길다. 로컬에서는 `ParallelGCThreads=10`(12코어 기준)이다. 지연이 중요한 API보다는 배치에 맞는다.

### Serial과 SerialOld

> 면접관: "운영에서 Serial GC를 쓰는 게 말이 돼요?"

**GC 스레드 하나로 Young과 Old를 STW 수집하는 가장 단순한 수집기이고, 작은 힙과 적은 CPU에서는 합리적입니다.**

GC 스레드를 조율하는 비용과 쓰기 장벽 비용이 가장 적다. JVM도 서버급이 아닌 머신(대략 CPU 2개 미만 또는 메모리 1792MB 미만)에서는 Serial을 자동으로 고른다. 이 기준은 HotSpot 소스에 근거한 것이고 출력으로는 확인하지 못했다.

앞의 커머스 서비스가 바로 이 경우다. 운영 설정이 `-XX:+UseSerialGC`, 힙이 약 980MB다. 이 선택이 맞는지는 `-Xlog:gc`로 Young과 Full 멈춤 시간을 재서 목표 p99와 비교해 판단한다. 힙이 커지면 Old 멈춤이 비례해서 길어진다는 점은 기억해 둔다.

꼬리질문: "왜 G1이 아니라 Serial을 명시했을까요?" 5화의 Remembered Set이 실마리다.

## 5화. 모든 면에서 좋은 GC는 왜 없어요?

Serial을 변호하던 지원자에게 면접관이 되물었다. "그럼 G1이나 ZGC는 왜 있어요?" 5장은 동시 수집이 무엇을 얻고 무엇을 내주는지 다룬다.

### 멈춤 시간과 처리량

> 면접관: "모든 면에서 좋은 GC가 왜 없어요?"

**멈춤을 줄이려면 애플리케이션과 동시에 수집해야 하고, 그 대가로 장벽 비용과 GC 스레드 CPU를 더 써서 처리량이 줄기 때문입니다.**

GC를 고른다는 건 멈춤 시간, 처리량, 메모리 사용량 가운데 무엇을 내줄지 고르는 일이다. 같은 부하에서 수집기만 바꿔 p99와 처리량, CPU 사용률을 비교한다.

### Safepoint

> 면접관: "safepoint가 뭐예요? GC 말고도 멈춰요?"

**JVM이 모든 애플리케이션 스레드를 멈춰 놓고 힙 상태를 안전하게 볼 수 있는 지점입니다.**

스레드는 즉시 멈추지 않는다. 메서드 반환이나 루프 back-edge 같은 다음 safepoint 확인 위치까지 가서 멈춘다. 이 도달 시간(time to safepoint)이 길면 멈춤도 길어진다. GC 말고도 역최적화와 일부 진단 작업이 safepoint를 쓴다. `-Xlog:safepoint`로 각 safepoint의 도달 시간과 멈춤 시간을 본다.

꼬리질문: "counted loop가 safepoint를 늦추는 이유는요?"

### Tri-color marking

> 면접관: "동시 마킹은 어떻게 해요?"

**객체를 흰색(미방문), 회색(방문했지만 자식 미처리), 검은색(자식까지 처리)으로 칠하며 마킹합니다.**

애플리케이션이 마킹 중에 참조를 바꾸면, 검은 객체가 흰 객체를 가리키는 동시에 회색에서 그 흰 객체로 가는 경로가 끊길 수 있다. 그러면 살아 있는 객체를 놓친다. 쓰기 장벽으로 이 경우를 막는다.

꼬리질문: "SATB와 incremental update는 이 문제를 어떻게 다르게 막아요?"

### SATB

> 면접관: "SATB가 뭐예요?"

**Snapshot-At-The-Beginning: 마킹 시작 시점에 살아 있던 객체는 모두 살아 있는 것으로 취급하는 방식입니다.**

참조가 덮어쓰이기 전의 옛 값을 쓰기 장벽이 기록해 둬서 놓치지 않게 한다. G1이 이 방식을 쓴다. 대가로 마킹 중에 죽은 객체가 다음 주기까지 남는다(floating garbage).

### Forwarding pointer (Brooks)

> 면접관: "객체를 옮기는 중에 애플리케이션이 접근하면요?"

**객체마다 "현재 사본이 어디 있는지" 가리키는 포인터를 두고, 접근할 때 그 포인터를 따라가게 하는 방식입니다(Brooks pointer).**

옮기기 전에는 자기 자신을, 옮긴 뒤에는 새 사본을 가리킨다. 초기 Shenandoah가 이 방식을 썼고, 나중에 load reference barrier 방식으로 바뀌었다. 객체마다 추가 공간과 간접 참조 비용이 든다.

### G1 region

> 면접관: "G1은 힙을 어떻게 나눠요?"

**힙을 같은 크기 region으로 나누고, 각 region이 Eden, Survivor, Old, Humongous 역할을 맡습니다.**

역할이 고정된 연속 영역이 아니어서, 쓰레기가 많은 region부터 골라 수집할 수 있다(Garbage First). region 크기는 힙 크기로 정해진다. 로컬에서는 `G1HeapRegionSize=8388608`(8MB, ergonomic)이다.

### G1 Mixed collection

> 면접관: "G1의 mixed GC는 뭐예요?"

**Young region 전체와, 동시 마킹으로 쓰레기가 많다고 확인된 일부 Old region을 함께 수집하는 GC입니다.**

Old 전체를 한 번에 수집하지 않고, 목표 멈춤 시간 안에 들어갈 만큼만 나눠 수집한다. 동시 마킹은 힙 점유율이 IHOP을 넘으면 시작한다. 로컬 기본값은 `InitiatingHeapOccupancyPercent=45`이고, 로그에는 `Pause Young (Mixed)`로 찍힌다.

### Remembered Set

> 면접관: "G1에서 region 하나만 수집할 때 다른 region의 참조는 어떻게 알아요?"

**region마다 "외부에서 나를 가리키는 위치"를 기록한 집합(RSet)을 두고, 수집할 때 그 RSet을 루트처럼 씁니다.**

4화의 card table을 일반화한 구조다. 대가로 메모리와 쓰기 장벽 비용이 Parallel이나 Serial보다 크다. 작은 힙에서는 이 고정 비용이 상대적으로 커서 Serial보다 불리할 수 있다. 4화의 꼬리질문 "왜 G1이 아니라 Serial을 명시했을까요?"에 꺼낼 수 있는 근거가 이것이다. 그 판단이 그 서비스에서도 맞았는지는 GC 로그로 따로 재 봐야 한다.

### Humongous object

> 면접관: "큰 배열이 G1에서 문제가 되는 이유는요?"

**region 크기의 절반 이상인 객체는 humongous로, 연속된 region에 바로 Old처럼 할당됩니다.**

Young에서 싸게 죽을 기회가 없고, 연속 region을 못 구하면 Full GC가 날 수 있다. 로그의 `Humongous regions` 수를 본다. 로컬 region이 8MB이니 4MB 이상인 객체가 여기에 해당한다.

### G1 Full GC

> 면접관: "G1에서도 Full GC가 나요?"

**납니다. 동시 수집이 할당 속도를 못 따라가 공간이 부족해지면 전체 힙을 STW로 수집합니다.**

JDK 10부터 Full GC도 병렬로 돌지만 여전히 긴 멈춤이다. 로그에서 `Pause Full`과 그 원인(`Allocation Failure`, `G1 Humongous Allocation`)을 찾는다.

### MaxGCPauseMillis

> 면접관: "목표 멈춤 시간을 10ms로 낮추면 좋아져요?"

**G1이 지키려는 멈춤 목표(기본 200ms)이고, 보장이 아니라 목표입니다.**

로컬 기본값도 `MaxGCPauseMillis=200`이다. 낮추면 한 번에 수집하는 region이 줄어 GC가 더 자주 돌고, 처리량이 떨어지며, 결국 할당 속도를 따라가지 못하면 Full GC가 난다.

### Shenandoah 동시 이주

> 면접관: "Shenandoah는 뭐가 특별해요?"

**객체 이동(evacuation)까지 애플리케이션과 동시에 해서 멈춤이 힙 크기와 거의 무관합니다.**

옮기는 중인 객체에 접근할 때 장벽이 최신 사본을 보게 한다. 3화에서 본 대로 Oracle JDK 빌드에는 없다.

### ZGC colored pointer와 load barrier

> 면접관: "ZGC는 어떻게 멈춤을 1ms 아래로 유지해요?"

**참조 포인터의 일부 비트에 GC 상태(색)를 넣고, 참조를 읽을 때 load barrier가 그 비트를 검사해 필요하면 고쳐 줍니다.**

마킹과 이동을 거의 모두 동시에 하고, STW로는 루트 처리 정도만 남는다. 장벽 비용 때문에 처리량이 줄 수 있다.

### Generational ZGC

> 면접관: "ZGC는 지금 세대별이에요?"

**네. JDK 21에 세대별 ZGC가 추가됐고(JEP 439), JDK 23에서 기본 모드가 됐으며(JEP 474), JDK 24에서 비세대 모드가 제거됐습니다(JEP 490).**

약한 세대 가설을 이용해 Young을 자주 수집하므로, 할당률이 높은 앱에서 효율이 좋아진다.

### OpenJ9 Balanced와 NUMA

> 면접관: "NUMA가 GC에 왜 중요해요?"

**NUMA는 CPU 소켓마다 가까운 메모리가 따로 있어서 먼 메모리 접근이 느린 구조이고, Balanced 같은 수집기는 region을 노드별로 배치해 원격 접근을 줄입니다.**

내 노트북에서는 `UseNUMA=false`(ergonomic)로 꺼져 있다.

### CMS

> 면접관: "CMS는 왜 사라졌어요?"

**동시 마크 스윕 수집기였지만 compaction이 없어 단편화가 쌓이고, 유지 비용이 커서 JDK 14에서 제거됐습니다(JEP 363).**

### Epsilon

> 면접관: "아무것도 안 하는 GC를 왜 만들었어요?"

**메모리를 할당만 하고 회수하지 않는 수집기입니다(JEP 318, JDK 11).**

GC 비용을 0으로 만든 기준선 측정, 수명이 아주 짧은 작업, 할당 압력 테스트에 쓴다. 힙이 차면 바로 OOM이다.

---

GC까지 넘긴 지원자에게 면접관이 3화에서 미뤄 둔 질문을 다시 꺼냈다. "아까 그 main 메서드요. 딱 한 번 호출되는데 언제 컴파일돼요?" 지원자는 이번에도 답하지 못했고, 집에 가서 직접 돌려 보기로 했다. [3편](/books/optimizing-java/keywords-03-jit-hardware/)은 그 출력에서 시작한다.

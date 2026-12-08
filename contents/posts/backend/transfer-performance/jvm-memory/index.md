---
title: "JVM 메모리 구조와 객체의 생명주기"
description: "스레드가 하나 늘면 메모리 그림에서 무엇을 더 그려야 할까. 힙과 스택을 나눠 그린 뒤, 메서드 밖에서 수수료 100원이 찍힌 영수증을 다시 읽어 봤다."
date: 2026-11-11
update: 2026-12-08
tags:
  - JVM
  - Java
  - 힙
  - 스택
  - GC
---

스레드 두 개가 영수증 하나를 나눠 쓴다고 하자. 하나는 수수료를 읽고 다른 하나는 영수증을 출력한다. 둘이 가리키는 객체는 같은데, 실행 중인 메서드와 다음에 실행할 명령은 다르다. 그림에서 어디까지 함께 쓰는지 나눠 봤다.

그래서 힙과 메서드 영역은 한 번만 그리고, **JVM 스택과 프로그램 카운터**(PC)는 스레드마다 하나씩 그렸다.

여기서 영수증을 만든 메서드가 먼저 끝났다고 하자. 스택에서 그 메서드가 빠졌는데도 바깥에서는 어떻게 수수료를 읽을까?

## JVM의 런타임 데이터 영역

![스레드가 하나 늘면 실행 위치와 호출 스택도 하나씩 늘어난다. 두 스레드는 같은 힙과 메서드 영역을 쓴다.](./00-runtime-areas.svg)

자바 메서드를 실행할 때 PC는 그 스레드가 실행 중인 JVM 명령을 가리킨다. JVM 스택에는 아직 끝나지 않은 메서드 호출의 기록이 남아 있다. 네이티브 메서드를 실행하는 동안의 PC 값은 JVM 명세에서 정하지 않는다. 구현에 따라 네이티브 호출에 별도의 스택을 쓸 수도 있다.

두 스레드가 함께 읽는 영수증 인스턴스는 힙에 있다. 배열도 힙에 둔다. 그 영수증 클래스에 어떤 필드와 메서드가 있는지, 메서드를 실행하려면 어떤 바이트코드가 필요한지는 메서드 영역에 저장한다.

메서드 영역에는 클래스나 인터페이스마다 **런타임 상수 풀**이 하나씩 있다. 다른 클래스의 메서드를 호출할 때 필요한 클래스 이름, 메서드 이름과 타입도 호출하는 쪽의 상수 풀에 들어간다. [JVM 명세 2.5절 런타임 데이터 영역](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-2.html#jvms-2.5)

그림에서는 힙과 메서드 영역을 역할에 따라 따로 그렸다. JVM 명세를 보면 메서드 영역도 논리적으로 힙의 일부다. 이 영역에서 GC를 하거나 빈 공간을 모을지는 구현에 맡긴다. [JVM 명세 2.5.4절 메서드 영역](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-2.html#jvms-2.5.4)

이제 JVM에 힙을 32MiB만 주면 프로세스 전체도 그만큼만 쓸까? `-Xmx`는 힙의 상한이다. HotSpot은 클래스 메타데이터 대부분을 네이티브 메모리의 **메타스페이스**에 저장하고, JIT가 만든 기계어도 별도의 **코드 캐시**에 둔다. 직접 버퍼의 데이터도 자바 힙 밖에 놓이는 경우가 있다. 프로세스 전체의 사용량을 볼 때는 이 공간들도 함께 센다. [HotSpot의 클래스 메타데이터](https://docs.oracle.com/en/java/javase/25/gctuning/other-considerations.html), [HotSpot 코드 캐시](https://docs.oracle.com/en/java/javase/25/vm/java-hotspot-virtual-machine-performance-enhancements.html), [Java 직접 버퍼](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/nio/ByteBuffer.html#direct)

## 스택 프레임 하나가 생기고 사라질 때

한 메서드가 자기 자신을 다시 호출해도 두 호출의 인자는 서로 덮어쓰지 않는다. 호출할 때마다 JVM 스택에 **프레임**을 하나씩 만들기 때문이다. 각 프레임에는 인자와 지역 변수를 담는 슬롯, 계산 중인 값을 올려놓는 **피연산자 스택**, 현재 클래스의 런타임 상수 풀을 가리키는 참조가 있다. 재귀가 너무 깊어져 허용된 스택 크기를 넘기면 `StackOverflowError`가 난다. [JVM 명세 2.6절 프레임](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-2.html#jvms-2.6)

스택이라는 말이 두 번 나왔다. 정수를 더하는 동안 어느 스택이 바뀔까? `iadd`를 실행하면 **한 프레임 안에서** 3과 4가 빠지고 7이 올라온다. 덧셈 명령에 피연산자의 위치를 따로 적을 필요가 없다. JVM을 스택 머신이라고 부르는 이유다. 그동안 호출 스택에는 같은 프레임이 그대로 있다. [JVM 명세 2.6.2절 피연산자 스택](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-2.html#jvms-2.6.2)

```java
record Box(int value) {}

static Box make(int value) {
    Box box = new Box(value);
    return box;
}
```

`Box result = make(7)`을 호출하면 정수 7이 두 군데에 들어간다. 하나는 `make`가 인자로 받은 지역 변수 `value`, 또 하나는 힙에 만든 `Box` 안의 필드다. 지역 변수 `box`에 담은 것은 그 객체를 가리키는 참조다.

![make 호출이 끝난 뒤에도 호출자의 result는 같은 Box를 가리킨다.](./01-frame-and-heap.svg)

`return box`는 새 `Box`를 하나 더 만들지 않는다. 호출자가 `result`로 받은 건 같은 객체를 가리키는 참조다. 그래서 `make`의 프레임이 끝난 뒤에도 호출자 쪽에서 그 객체의 필드를 읽을 수 있다.

## new가 공간을 얻고 생성자가 값을 채우는 순서

소스에는 `new Box(value)` 한 줄뿐인데 바이트코드 그림에는 `new`와 `invokespecial`이 따로 보인다. `Box` 클래스가 아직 초기화되지 않았다면 JVM은 클래스부터 초기화한다. 그다음 새 인스턴스의 공간을 확보하고 필드를 기본값으로 준비한다. 여기까지 `int` 필드의 값은 0이다. 생성자가 실행돼야 비로소 7이 들어간다. [JVM 명세의 new 명령](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.new)

![각 행은 명령 하나가 끝난 직후다. dup 다음의 U 두 개는 같은 객체를 가리킨다. 생성자 호출이 끝나면 초기화된 참조 R 하나가 남는다.](./02-new-and-init.svg)

그림에서 `dup` 다음 행을 보면 U가 두 개다. 객체를 두 번 만든 걸까? `new`는 한 번만 실행됐다. `dup`이 복사한 건 그 객체를 가리키는 참조다.

`invokespecial`은 참조 하나와 정수 7을 꺼내 생성자를 호출한다. 생성자가 끝나면 남은 참조는 초기화된 객체를 가리킨다. `astore_1`으로 지역 변수 `box`에 이 참조를 저장하고, `aload_1`으로 다시 꺼낸다. `areturn`에서 호출자가 받는 값이 바로 이 참조다. [앞 글에서 본 피연산자 스택](/backend/transfer-performance/02-jvm-execution/#diagram-01-stack-machine)

HotSpot 객체에는 필드 외에도 타입과 잠금 상태 등을 기록하는 헤더가 있다. `Box` 하나를 만들 때 필요한 공간에는 이 헤더와 정렬에 필요한 여백까지 들어간다. [HotSpot 객체 헤더](https://docs.oracle.com/en/java/javase/25/gctuning/other-considerations.html)

힙을 함께 쓰면 두 스레드가 객체 하나를 만들 때마다 같은 빈자리를 두고 경쟁할까? HotSpot은 공유 힙의 일부를 스레드별 할당 버퍼(**TLAB**)로 미리 나눠 줄 수 있다. 자기 버퍼에 자리가 남아 있으면 그 안에서 다음 할당 위치만 객체 크기만큼 옮긴다.

버퍼를 나눈 기준은 **누가 할당하느냐**다. 그곳에 만든 영수증도 다른 스레드에 참조를 넘기면 그 스레드도 같은 영수증을 읽는다. [OpenJDK 25의 TLAB 할당 코드](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/gc/shared/memAllocator.cpp)

JIT가 필요한 필드 값만으로 계산을 끝낼 수 있으면 실제 할당을 생략하기도 한다. 바이트코드의 `new` 개수만 세서는 힙 사용량을 계산하기 어렵다. [HotSpot의 탈출 분석](https://docs.oracle.com/en/java/javase/25/vm/java-hotspot-virtual-machine-performance-enhancements.html#GUID-6BD8FCB5-995B-4AE9-BFAA-B2C7DE2BA5CD)

## GC가 살아 있는 객체를 찾고 공간을 회수하는 과정

`make`는 끝났지만 호출자의 `result`로 `Box`에 닿을 수 있었다. GC도 실행 중인 스레드가 계속 사용할 참조 같은 **GC 루트**에서 출발해 객체 사이의 연결을 따라간다. 일반 참조를 따라 루트에서 닿는 객체는 살아 있다. 도중에 다른 객체의 필드나 배열을 거쳐도 마찬가지다.

![루트에서 보관 목록을 거쳐 객체에 닿는다. 목록에서 마지막 연결을 끊으면 GC가 그 객체의 공간을 회수할 수 있다.](./03-gc-reachability.svg)

목록에서 영수증 하나를 지웠다고 하자. 그림 속 목록에서 출발하는 화살표 하나가 지워진다. 그런데 호출자의 지역 변수에도 그 영수증이 남아 있다면? 루트에서 출발할 길이 하나 더 있으니 여전히 회수 대상이 아니다. 이렇게 루트에서 객체까지 길이 남아 있는지를 **도달 가능성**이라고 한다.

두 객체가 서로 참조해도 루트에서 어느 쪽에도 닿을 수 없으면 둘 다 회수 대상이다. 반대로 이미 기한이 지난 항목도 살아 있는 목록에 계속 두면 GC를 몇 번을 해도 남는다. [Java의 도달 가능성 정의](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/package-summary.html#reachability)

플러그인을 내렸는데도 클래스가 남는 경우를 생각해 보자. 플러그인 객체를 모두 지워도 애플리케이션이 **그 클래스를 정의한 로더**를 보관하고 있으면 그 로더가 정의한 일반 클래스는 남는다. 로더 자체가 회수 대상이 되면 클래스도 언로딩 대상이 된다. 실제로 언제 언로드할지는 JVM에 달렸다. 부트스트랩 로더가 정의한 클래스는 제외된다. [Java 언어 명세 12.7절 클래스와 인터페이스의 언로딩](https://docs.oracle.com/javase/specs/jls/se25/html/jls-12.html#jls-12.7)

실제로 빈 공간을 만드는 방식은 수집기마다 다르다. **G1**은 힙을 같은 크기의 리전(region)으로 나눈다. 작은 새 객체는 보통 Eden 리전에 들어간다. 젊은 세대 수집에서 살아남은 객체는 Survivor나 Old 리전으로 옮긴다. 일반적인 대피(evacuation) 과정에서는 선택한 리전의 살아 있는 객체를 다른 리전으로 복사하고 참조를 고친다. 대피를 마친 리전은 통째로 다시 할당에 쓸 수 있다. [JDK 25 G1의 힙 배치와 회수 과정](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-g1-garbage-collector1.html)

## 영수증 예제로 보는 객체의 수명

`Box`를 수수료 100원이 찍힌 영수증으로 바꿔 보자. `saveForLater` 안에서 영수증을 만들고 그 참조를 `static` 필드 `saved`에 넣는다. 메서드 밖에서 `saved.feeWon()`을 찍으면 100이 나온다. 메서드의 프레임은 사라져도 `static` 필드가 영수증을 계속 가리키기 때문이다.

그다음에는 `saved = null`로 마지막 강한 참조를 끊는다. 영수증을 확인하려고 강한 참조를 하나 더 남겨 두면 그 참조 때문에 영수증이 살아남는다. 그래서 미리 걸어 둔 `WeakReference`가 큐에 들어오는지만 최대 2초 기다린다. [실행할 Java 소스](./evidence/ReceiptMemoryDemo.java), [바이트코드 발췌](./evidence/receipt-javap.txt)

| 같은 코드, 다른 실행 조건 | 2초 안에 큐에서 약한 참조를 받았나? |
| --- | --- |
| G1에서 `System.gc()` 요청 허용 | 받을 것으로 예상한다. 이 요청으로 GC가 돌면 약하게만 도달 가능한 영수증의 참조가 지워지고 큐에 들어간다. |
| `-XX:+DisableExplicitGC`로 명시적 요청 무시 | `System.gc()`가 무시되므로, 2초 안에 다른 이유로 GC가 돌지 않으면 통지가 오지 않는다. |

두 실행 모두 `saved = null`로 영수증에 닿는 강한 참조는 끊겼다. 차이는 그 뒤 2초 안에 GC가 돌았느냐다. 약한 참조는 GC가 그 객체를 약하게만 도달 가능하다고 판단한 뒤에야 지워지고 큐에 들어간다. [java.lang.ref의 도달 가능성](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/package-summary.html), [DisableExplicitGC 옵션](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html)

![같은 영수증을 버린 두 우편함 중 한쪽에만 통지 카드가 꽂히고 다른 쪽은 시계가 2초를 지나도 비어 있다.](./scene-one-empty-mailbox.webp)

마지막 강한 참조가 사라진 줄은 코드에서 짚을 수 있다. 큐에서 통지를 받은 시점에는 GC가 약한 참조를 처리했다는 것도 안다. 영수증이 차지했던 자리에 다음 객체를 언제 할당했는지는 이 출력에 없다. [기본 실행 출력](./evidence/receipt-stdout.txt), [G1 로그](./evidence/receipt-gc.txt), [대조 실행 명령과 출력](./evidence/receipt-no-explicit-gc.txt)

## 자료의 그림을 실제 코드와 맞춰 보기

네이버 D2의 2011년 JVM 그림에는 PermGen이 나온다. 그런데 영수증 예제를 실행한 JDK 25의 HotSpot에서는 그 이름을 찾을 수 없다. 지금은 클래스 메타데이터 대부분을 메타스페이스에 둔다. [D2의 JVM Internal](https://d2.naver.com/helloworld/1230)

Pratik T의 예제를 보면서 “그럼 `int`는 스택에 있나?”라는 질문을 다시 생각해 봤다. 위의 `make(7)`에서 메서드 인자도 `int`이고 `Box` 안의 필드도 `int`다. 인자로 받은 값은 프레임에, 인스턴스 필드는 객체 안에 그려야 두 개의 7이 구분된다. 이 그림은 코드의 참조 관계를 나타낸다. JIT가 이 할당을 없앴다면 실제 힙에는 `Box`가 생기지 않는다. [Understanding JVM Memory Allocation](https://medium.com/@pratik.941/understanding-jvm-memory-allocation-a-tutorial-d06e830e615f), [HotSpot의 탈출 분석](https://docs.oracle.com/en/java/javase/25/vm/java-hotspot-virtual-machine-performance-enhancements.html)

그림에서 클래스마다 따로 그렸던 상수 풀은 언제 만들까? JDK 11의 `ClassFileParser`에서 `ConstantPool::allocate` 호출 다음에 `parse_constant_pool`이 나온다. 먼저 상수 풀이 쓸 자리를 잡고, 그다음 클래스 파일에 기록된 항목을 읽는다. [JDK 11의 상수 풀 할당과 파싱](https://github.com/AdoptOpenJDK/openjdk-jdk11/blob/19fb8f93c59dfd791f62d41f332db9e306bc1422/src/hotspot/share/classfile/classFileParser.cpp#L6061-L6070), [클래스 로딩 오류 재현](/backend/transfer-performance/class-loading/)

`return`을 실행했을 때 사라진 것은 메서드의 프레임 하나였다. 영수증을 가리키는 마지막 강한 참조는 그 뒤에 `saved = null`을 실행했을 때 사라졌다. [JVM 면접 연습 25문항과 『자바 최적화』 6장과 7장 복습](./evidence/interview.html)

참조를 하나 더 만들어도 `Box`는 여전히 하나였다. 배열에서는 어떨까. 참조를 다른 칸에 복사할 때, 특히 아직 읽지 않은 원본 칸과 목적지가 겹칠 때 무슨 일이 생기는지 이어서 살펴본다. [System.arraycopy에서 CPU의 복사 명령까지](/backend/transfer-performance/system-arraycopy/)

---
title: "3장. JVM은 내 코드를 어떻게 실행할까"
description: "System.out.println 한 줄은 javap로 열면 명령 네 개가 되고, println을 부르는 건 그중 하나뿐이다. 나머지 셋이 피연산자 스택에 무엇을 올리는지 따라가며 『Optimizing Cloud Native Java』 3장이 왜 C++의 zero-overhead 원칙과 다른 길을 갔는지 읽었다."
date: 2026-11-14
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 바이트코드
---

`System.out.println("Hello, World!");` 한 줄을 컴파일해서 `javap`로 열면 명령이 네 개 나온다. 그중 `println`을 부르는 명령은 세 번째 하나뿐이다.

자바로 개발할 때는 다 쓴 객체의 메모리를 직접 반납할 일이 없다. 자주 호출하는 메서드가 있으면 JVM이 그 메서드를 기계어로 컴파일하기도 한다. 『Optimizing Cloud Native Java』 3장은 이런 일을 JVM이 대신 맡는다고 하면서도, 성능에 관심이 있다면 "JVM 기술 스택의 기본"은 알아야 한다고 한다.

여기서 말하는 기술 스택의 기본이 뭘까?

## JVM 기술 스택의 개괄

자바 프로그램 하나를 실행할 때 각 layer가 맡는 일은 다음과 같다.

<table id="diagram-runtime-layers" class="runtime-layers" aria-label="자바 프로그램을 실행하는 각 layer의 역할">
  <thead><tr><th scope="col">Layer</th><th scope="col">무슨 일을 맡는가?</th></tr></thead>
  <tbody>
    <tr><th scope="row">자바 애플리케이션</th><td>프로그램 로직 정의</td></tr>
    <tr><th scope="row">JVM</th><td>클래스 로딩과 바이트코드 실행</td></tr>
    <tr><th scope="row">운영체제</th><td>메모리 할당과 스레드 스케줄링</td></tr>
    <tr><th scope="row">하드웨어 (CPU)</th><td>기계어 명령 실행</td></tr>
  </tbody>
</table>

표에서 JVM이 맡은 일은 '바이트코드 실행'이다. 그럼 `Hello, World!`를 출력할 때 JVM은 어떤 명령을 실행할까?

```java
public class HelloWorld {
    public static void main(String[] args) {
        System.out.println("Hello, World!");
    }
}
```

`HelloWorld.java`로 저장하고 `javac`로 컴파일하면 `HelloWorld.class`가 생긴다. `java HelloWorld`로 실행하면 터미널에 `Hello, World!`가 찍힌다.

```sh
javac HelloWorld.java
java HelloWorld
```

`HelloWorld.class`를 `javap -c`로 열면 `main`의 바이트코드를 볼 수 있다.

```sh
javap -c HelloWorld
```

```text
0: getstatic     #7     // Field java/lang/System.out:Ljava/io/PrintStream;
3: ldc           #13    // String Hello, World!
5: invokevirtual #15    // Method java/io/PrintStream.println:(Ljava/lang/String;)V
8: return
```

소스에 한 줄 쓴 `println`은 세 번째 명령에 나온다. 그 앞의 두 줄은 어디에 쓰일까?

## 인터프리팅과 클래스 로딩

`java HelloWorld`를 실행할 때 실제로 동작하는 건 OpenJDK에 들어 있는 JVM 구현체 **HotSpot**이다.

`main`을 호출하려면 먼저 `HelloWorld` 클래스를 읽어야 한다. `java.lang.Object` 같은 핵심 클래스는 Bootstrap 로더가, `HelloWorld` 같은 내 클래스는 Application 로더가 읽는다. 클래스를 읽고 초기화까지 끝나야 `main`이 호출된다.

메서드를 호출하면 그 스레드의 JVM 스택에 **프레임**이 생긴다. 프레임 안에는 명령을 실행하면서 값을 잠시 올려 두는 **피연산자 스택**이 있다. 인터프리터는 바이트코드를 한 명령씩 읽어서 실행한다.

첫 줄의 `getstatic`은 `System.out` 필드에서 표준 출력에 쓰는 `PrintStream` 객체의 참조를 읽어 스택에 올린다. 두 번째 줄의 `ldc`는 문자열 `"Hello, World!"`의 참조를 그 위에 올린다.

<figure data-play-on-view id="diagram-println">

![println 호출 직전 main 프레임의 피연산자 스택. 아래에는 System.out의 참조, 위에는 문자열의 참조가 있다.](./heap-backing.svg)

</figure>

세 번째 줄의 `invokevirtual`에서 이 두 값이 쓰인다. 위에 있던 문자열을 인수로 꺼내고, 그 아래에 있던 `System.out`의 `println`을 호출한다. 그래서 터미널에 `Hello, World!`가 찍힌다. 마지막 `return`은 반환값 없이 `main`을 끝낸다.

### `return a + b;`

`HelloWorld`에 두 정수를 더하는 메서드를 하나 더 넣으면 이번에는 스택에 숫자가 올라간다.

```java
static int add(int a, int b) {
    return a + b;
}
```

다시 컴파일하고 `javap -c HelloWorld`로 열면 `add`의 명령은 이렇다.

```text
0: iload_0
1: iload_1
2: iadd
3: ireturn
```

`iadd`는 `int` 두 개를 더하라는 명령이다. 그런데 옆에는 `a`도 `b`도 없다. 그럼 뭘 더하라는 걸까?

`add(2, 3)`으로 호출해 보자. 첫 번째 인수 2는 프레임의 지역 변수 0번 자리에, 두 번째 인수 3은 1번 자리에 들어간다.

덧셈 바로 위의 두 줄은 그 값을 읽어 오는 명령이다. `iload_0`이 0번 자리의 2를 스택에 올리고, `iload_1`이 그 위에 1번 자리의 3을 올린다. `iadd`는 스택에서 그 둘을 꺼내 더하고 5를 올린다. 다음 명령이 바로 `ireturn`이다. 스택에 남은 5를 꺼내 호출자에게 돌려준다.

더할 값도 결과도 피연산자 스택에 있으니 명령 옆에 변수 이름이 필요 없다. 그래서 JVM을 **스택 기반** 인터프리터라고 한다.

<figure data-play-on-view>

![add(2, 3)을 실행하면 피연산자 스택에 2와 3이 쌓이고, iadd 뒤에는 5가 남는다. ireturn은 5를 호출자에게 반환한다.](./interpreter-loop.svg)

</figure>

<details>
<summary>객체 하나를 반환할 때는 왜 dup이 나올까?</summary>

`HelloWorld`에 아래 메서드를 추가한 다음 다시 컴파일한다.

```java
static Object make() {
    return new Object();
}
```

`javap -c HelloWorld`의 `make()` 부분이다.

```text
0: new           #2    // class java/lang/Object
3: dup
4: invokespecial #1    // Method java/lang/Object."<init>":()V
7: areturn
```

![make()의 피연산자 스택에 남은 참조는 new 뒤 1개, dup 뒤 2개, 생성자가 정상 종료된 뒤 1개다. areturn에서 마지막 참조가 호출자에게 넘어가고 make() 프레임은 사라진다.](./dup-operand-stack.svg)

`new`는 힙에 객체를 하나 만들고 스택에 그 참조를 올린다. 바로 다음 줄의 `dup`(duplicate)은 스택 맨 위의 값을 하나 복사한다. 그래서 같은 객체를 가리키는 참조가 두 개다.

`invokespecial`은 그중 하나를 꺼내 `Object()` 생성자를 호출한다. 생성자는 아무 값도 반환하지 않는다. 마지막 `areturn`이 호출자에게 돌려주는 건 `dup` 덕분에 스택에 남아 있던 참조다.

</details>

## 왜 이렇게 돌아서 갈까

`iadd` 하나를 실행하려고 값을 스택에 올렸다 내린다. 레지스터를 쓰는 CPU라면 명령 하나로 끝난다([키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 3-05).

C++이라면 빌드할 때 특정 CPU용 기계어로 미리 컴파일했을 것이다. 자바는 그 대신 HotSpot이 프로그램이 도는 모습을 지켜보다가 자주 실행되는 메서드와 루프를 기계어로 컴파일한다. JIT 컴파일이다(3-08).

그래서 `javap`로 본 네 명령이 CPU가 실제로 실행하는 모양과 같다는 보장은 없다. 컴파일 과정은 6장에서 다시 나온다.

## HotSpot이 클래스와 객체를 따로 관리하는 이유

`add(2, 3)`이 5를 돌려주면 그 호출에 쓴 프레임은 사라진다. 그다음에 `add(4, 5)`를 호출하면 인수 4와 5가 들어갈 프레임은 새로 생긴다. 두 호출에서 실행할 `iadd`는 이미 로딩한 같은 메서드에 들어 있다.

앞에서 출력한 `"Hello, World!"`는 자바 힙에 있는 `String` 객체다. `add`의 바이트코드는 힙이 아니라 힙 밖의 **메타스페이스**에 있다. HotSpot이 `HelloWorld`를 로딩할 때 메서드 정보와 바이트코드를 그곳에 둔다. 그래서 `add` 호출이 끝나도 메서드는 남는다.

![add를 두 번 호출하면 프레임은 새로 생긴다. 인수와 반환값은 달라도 두 호출이 쓰는 바이트코드는 메타스페이스의 같은 메서드에 있다.](./hotspot-process-memory.svg)

## 확인하는 법

`javap -c`의 `#7`, `#13`, `#15`는 클래스 파일의 상수 풀 번호다. `-v`를 붙이면 상수 풀까지 보인다. `ldc #13`이 가리키는 항목은 이런 모양이다.

```text
#13 = String             #14            // Hello, World!
#14 = Utf8               Hello, World!
```

`#13`은 문자열 상수이고, 실제 글자는 `#14`의 UTF-8 항목에 있다.

클래스가 어느 경로에서 올라왔는지는 `-Xlog:class+load`로 볼 수 있다(3-01).

## 처음 틀리게 이해했던 것

호출 명령이 왜 `invokestatic`, `invokevirtual`, `invokespecial`로 나뉘는지 답할 때 나는 근거를 거꾸로 댔다.

> invokestatic은 런타임에 실제 타입을 봐야 함

실제 타입을 보는 쪽은 `invokevirtual`이다. 위의 `invokevirtual #15`는 스택에서 인수를 꺼낸 다음, 그 아래에 있던 `System.out` 객체의 런타임 클래스를 보고 실행할 `println`을 고른다.

`invokestatic`은 받는 쪽 객체가 없다. 어떤 메서드를 부를지가 클래스 이름과 메서드 디스크립터로 이미 정해져 있다. `make()`의 `invokespecial`은 생성자처럼 재정의와 상관없이 정확히 그 메서드를 불러야 할 때 쓴다.

3장 키워드는 키워드 학습 2편의 3-01부터 3-18까지에 문제로 모아 두었다.

## 아직 모르는 것

인터프리터를 `while` 안의 `switch`로 생각하면 이해는 쉽다(3-06). 그런데 6장에 따르면 HotSpot의 인터프리터는 시작할 때마다 새로 만들어 내는 template interpreter다. 그렇게 만든 코드가 `iload_0`에서 `iadd`로 어떻게 넘어가는지는 아직 따라가 보지 못했다.

자바 메모리 모델은 3장에서 소개만 하고 넘어간다. `volatile`이 실제로 어떤 명령을 만들어 내는지는 아직 확인하지 못했다(3-10).

## 참고자료

- 『Optimizing Cloud Native Java』 3장, 「Interpreting and Classloading」, 「Executing Bytecode」, 「Introducing HotSpot」, 「Introducing Just-in-Time Compilation」, 「JVM Memory Management」
- JVM 명세 25, [런타임 데이터 영역](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-2.html#jvms-2.5), [프레임](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-2.html#jvms-2.6), [피연산자 스택](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-2.html#jvms-2.6.2), [상수 풀](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-4.html#jvms-4.4), [클래스 로딩](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-5.html#jvms-5.3), [링킹](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-5.html#jvms-5.4), [초기화](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-5.html#jvms-5.5)
- JVM 명세 25의 바이트코드 명령, [getstatic](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.getstatic), [ldc](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.ldc), [invokevirtual](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.invokevirtual), [invokestatic](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.invokestatic), [return](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.return), [new](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.new), [dup](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.dup), [invokespecial](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.invokespecial), [areturn](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.areturn), [iadd](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.iadd), [ireturn](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html#jvms-6.5.ireturn)
- [OpenJDK의 HotSpot](https://openjdk.org/groups/hotspot/)
- [메타스페이스의 클래스 로더별 할당과 회수](https://openjdk.org/jeps/387)
- [OpenJDK 25에서 메서드의 바이트코드를 보관하는 ConstMethod](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/constMethod.hpp)
- [HotSpot의 클래스 메타데이터](https://docs.oracle.com/en/java/javase/25/gctuning/other-considerations.html)
- [통합 JVM 로깅, JEP 158](https://openjdk.org/jeps/158)
- [RISC-V 정수 연산 명령](https://docs.riscv.org/reference/isa/v20260120/unpriv/rv32.html)
- [Pratik T의 JVM 구성도](https://medium.com/@pratik.941/understanding-jvm-memory-allocation-a-tutorial-d06e830e615f)

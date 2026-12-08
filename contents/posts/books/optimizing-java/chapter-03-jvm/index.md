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

자바로 개발할 때는 다 쓴 객체의 메모리를 직접 반납할 일이 없다. 자주 호출하는 메서드가 있으면 JVM이 그 메서드를 기계어로 컴파일하기도 한다. 『Optimizing Cloud Native Java』 3장 첫머리는 이런 일을 개발자 대신 JVM이 맡는다고 말한 뒤 바로 단서를 단다. 성능에 관심이 있다면 "JVM 기술 스택의 기본"은 알아야 한다.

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

여기까지 JVM이라고 불렀는데, `java HelloWorld`를 실행할 때 실제로 동작하는 건 OpenJDK에 들어 있는 **HotSpot**이다. JVM 명세가 `.class` 파일의 형식과 각 명령의 동작을 정하고, HotSpot은 그 명세를 구현한다.

`main`을 호출하려면 먼저 `HelloWorld` 클래스를 읽어야 한다. 책은 이 일을 클래스 로더의 사슬로 설명한다. 맨 앞의 Bootstrap 로더가 `java.lang.Object` 같은 핵심 클래스가 든 `java.base` 모듈을 올린다. 나머지 JDK 모듈은 Platform 로더가, `HelloWorld`처럼 클래스패스에 있는 내 클래스는 Application 로더가 맡는다. 클래스를 읽은 뒤 HotSpot이 클래스를 준비하고 초기화하면 그제야 `main`이 호출된다.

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

더할 값도 결과도 피연산자 스택에 있으니 명령 옆에 변수 이름이 필요 없다. 책에서 JVM을 **스택 기반** 인터프리터라고 부르는 이유다.

<figure data-play-on-view>

![add(2, 3)을 실행하면 피연산자 스택에 2와 3이 쌓이고, iadd 뒤에는 5가 남는다. ireturn은 5를 호출자에게 반환한다.](./interpreter-loop.svg)

</figure>

<details>
<summary>RISC-V의 덧셈 명령과 비교하면</summary>

RISC-V의 덧셈 명령은 `add x5, x6, x7`처럼 쓴다. `x6`와 `x7`에서 값을 읽어 더하고 `x5`에 쓰라는 뜻이다. JVM의 `iadd`에서는 두 입력값과 결과가 놓일 자리가 피연산자 스택으로 정해져 있다.

</details>

<details>
<summary>인터프리터는 이 네 명령을 어떻게 실행할까?</summary>

`iload_1`에서는 값을 올리고, 바로 다음 줄 `iadd`에서는 두 개를 꺼낸다. 책은 인터프리터의 이 동작을 `while` 안의 `switch`로 설명한다. 루프를 한 번 돌 때마다 명령을 하나 읽고, 그 명령에 맞는 `case`로 간다.

```text
while (실행할 명령이 남아 있다) {
    switch (다음 명령을 읽는다) {
        case iload_0:
            stack.push(locals[0])
            break
        case iload_1:
            stack.push(locals[1])
            break
        case iadd:
            b = stack.pop()
            a = stack.pop()
            stack.push(a + b)
            break
        case ireturn:
            return stack.pop()
    }
}
```

</details>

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

`iadd` 하나를 실행하려고 값을 스택에 올렸다 내리는 건 CPU 입장에서 돌아가는 길이다. RISC-V라면 레지스터 세 개로 한 번에 끝난다. 그런데도 JVM은 왜 이렇게 만들어졌을까?

책은 「Introducing HotSpot」 절에서 C++과 나란히 놓고 답한다. C++은 비야네 스트롭스트룹이 말한 zero-overhead 원칙을 따른다. 쓰지 않는 기능에는 비용을 내지 않고, 쓰는 기능은 손으로 짜도 더 낫게 만들 수 없어야 한다. 그러려면 소스를 빌드할 때 특정 CPU용 기계어로 미리 컴파일해야 하고, 개발자가 운영체제와 하드웨어의 사정을 직접 알아야 한다. 인터프리터나 가상 머신은 이 원칙과 맞지 않는다.

> Java has never subscribed to the zero-overhead abstraction philosophy.

자바는 반대쪽을 골랐다. HotSpot은 프로그램이 실행되는 모습을 지켜보고, 성능에 가장 도움이 될 곳에 최적화를 건다. 이 절의 마지막 문장이 3장의 태도를 요약한다. HotSpot의 목표는 JVM에 맞춰 프로그램을 비트는 대신, 관용적인 자바를 쓰고 좋은 설계 원칙을 따르게 하는 것이다.

지켜본 결과로 하는 일이 JIT 컴파일이다. HotSpot이 컴파일하는 단위는 메서드와 루프다. 인터프리터로 돌리면서 자주 실행되는 곳을 찾고, 그 실행 기록을 근거로 기계어를 만든다. 책은 여기에 경고를 하나 붙인다.

> JIT-compiled code executing on the JVM may well look nothing like the original Java source code.

`javap`로 본 네 명령도 실제로 CPU가 실행하는 모양은 아닐 수 있다는 얘기다. 1장에서 옛 성능 팁이 지금 JVM에서 해가 된다고 했던 이유가 여기서 이어진다. 소스를 보고 성능을 짐작하면 틀리기 쉽다. 그래서 이 책은 재고 나서 판단하라고 거듭 말한다. 실제 컴파일 과정은 6장에서 다시 나온다.

3장의 뒷부분은 메모리 관리, 스레드와 자바 메모리 모델, 모니터링 도구, JDK 배포판과 릴리스 주기를 한 절씩 소개하고 넘어간다. 그중 메모리는 바로 위의 예제로 한 가지를 짚을 수 있다.

## HotSpot이 클래스와 객체를 따로 관리하는 이유

`add(2, 3)`이 5를 돌려주면 그 호출에 쓴 프레임은 사라진다. 그다음에 `add(4, 5)`를 호출하면 인수 4와 5가 들어갈 프레임은 새로 생긴다. 두 호출에서 실행할 `iadd`는 이미 로딩한 같은 메서드에 들어 있다.

앞에서 출력한 `"Hello, World!"`는 자바 힙에 있는 `String` 객체다. `add`의 바이트코드는 어디에 있을까? HotSpot은 `HelloWorld`를 로딩할 때 메서드 정보와 바이트코드를 힙 밖의 **메타스페이스**에 둔다. 이 정보는 클래스를 읽은 로더별로 묶어서 관리한다. 그래서 `add` 호출이 끝나도 메서드는 남고, 나중에 클래스 로더가 회수될 때 그 메모리도 함께 정리할 수 있다.

![add를 두 번 호출하면 프레임은 새로 생긴다. 인수와 반환값은 달라도 두 호출이 쓰는 바이트코드는 메타스페이스의 같은 메서드에 있다.](./hotspot-process-memory.svg)

## 확인하는 법

`javap -c`의 `#7`, `#13`, `#15`는 클래스 파일의 상수 풀 번호다. `-v`를 붙이면 상수 풀까지 보인다. `ldc #13`이 가리키는 항목은 이런 모양이다.

```text
#13 = String             #14            // Hello, World!
#14 = Utf8               Hello, World!
```

`#13`은 문자열 상수이고, 실제 글자는 `#14`의 UTF-8 항목에 있다. `invokevirtual #15`도 같은 식으로 따라가면 `Methodref`에서 `PrintStream` 클래스와 `println:(Ljava/lang/String;)V`라는 이름과 디스크립터로 이어진다.

어느 로더가 어떤 클래스를 어디서 읽었는지는 `-Xlog:class+load`로 볼 수 있다.

```sh
java -Xlog:class+load HelloWorld
```

출력에는 `java.lang.Object`나 `java.io.PrintStream`이 JDK의 공유 아카이브(`source: shared objects file`)에서 왔다는 줄과, `HelloWorld`가 `source: file:` 뒤의 디렉터리에서 왔다는 줄이 섞여 나온다. 운영에서 `ClassNotFoundException`이 났다면 이 로그로 클래스가 어느 경로에서 올라왔는지부터 본다.

## 처음 틀리게 이해했던 것

호출 명령이 왜 `invokestatic`, `invokevirtual`, `invokespecial`로 나뉘는지 답할 때 나는 근거를 거꾸로 댔다.

> invokestatic은 런타임에 실제 타입을 봐야 함

실제 타입을 보는 쪽은 `invokevirtual`이다. 위의 `println` 호출을 다시 보면 된다. `invokevirtual #15`는 스택에서 인수를 꺼낸 다음, 그 아래에 있던 `System.out` 객체의 런타임 클래스를 보고 실행할 `println`을 고른다. 받는 쪽 객체(receiver)가 있어야 하는 이유도 이 선택 때문이다. `invokestatic`은 받는 쪽 객체가 없다. 어떤 메서드를 부를지가 클래스 이름과 메서드 디스크립터로 이미 정해져 있어서 런타임 타입을 볼 일이 없다. `make()`의 `invokespecial`은 생성자처럼 재정의와 상관없이 정확히 그 메서드를 불러야 할 때 쓴다.

3장 키워드는 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 3-01부터 3-18까지에 문제로 모아 두었다.

## 아직 모르는 것

책은 `while` 안의 `switch`가 받아들일 만한 그림이라고 하면서도, HotSpot의 실제 인터프리터는 더 복잡하다고 적는다. 6장에 따르면 HotSpot은 시작할 때마다 인터프리터를 새로 만들어 내는 template interpreter다. 그렇게 만든 코드가 `iload_0`에서 `iadd`로 어떻게 넘어가는지는 아직 따라가 보지 못했다.

3장 뒷부분의 자바 메모리 모델은 한 스레드가 쓴 값이 다른 스레드에 언제 보이는지를 다루는데, 이 장에서는 소개만 하고 넘어간다. `volatile`이 실제로 어떤 명령을 만들어 내는지는 아직 확인하지 못했다.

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

---
title: "3장. JVM은 내 코드를 어떻게 실행할까"
description: "기술 스택의 기본이 뭔지 몰라서 Hello World를 javap로 열었다. println 한 줄이 명령 네 개였고, 그중 invokevirtual을 두고는 근거를 거꾸로 댄 적이 있다."
date: 2026-11-14
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 바이트코드
---

3장은 성능에 관심이 있다면 "JVM 기술 스택의 기본"은 알아야 한다는 말로 시작한다.

기술 스택의 기본..? 그게 뭘까.

layer로 나눠 보면 JVM이 맡는 일은 클래스 로딩과 바이트코드 실행이다. 그럼 실행되는 바이트코드를 직접 보면 되겠다.

```java
public class HelloWorld {
    public static void main(String[] args) {
        System.out.println("Hello, World!");
    }
}
```

```sh
javac HelloWorld.java
javap -c HelloWorld
```

```text
0: getstatic     #7     // Field java/lang/System.out:Ljava/io/PrintStream;
3: ldc           #13    // String Hello, World!
5: invokevirtual #15    // Method java/io/PrintStream.println:(Ljava/lang/String;)V
8: return
```

한 줄 썼는데 명령이 네 개다. `println`을 부르는 건 세 번째 하나뿐이고.

이 명령들이 돌기 전에 `HelloWorld` 클래스부터 읽어야 `main`을 부를 수 있다. `java.lang.Object` 같은 핵심 클래스는 Bootstrap 로더가, 내 클래스는 Application 로더가 읽는다. ( 클래스로더 순서를 물었을 때 이름은 다 댔는데, 부모 로더에게 먼저 맡긴다는 방향은 빼먹었다. )

앞의 두 줄은 재료를 올려 두는 일이다. 메서드를 호출하면 그 스레드의 JVM 스택에 프레임이 생기고, 프레임 안에 피연산자 스택이 있다. `getstatic`이 `System.out`의 참조를, `ldc`가 문자열 `"Hello, World!"`의 참조를 그 위에 쌓는다.

<figure data-play-on-view id="diagram-println">

![println 호출 직전 main 프레임의 피연산자 스택. 아래에는 System.out의 참조, 위에는 문자열의 참조가 있다.](./heap-backing.svg)

</figure>

`invokevirtual`은 위에 있던 문자열을 인수로 꺼내고, 그 아래 남은 `System.out`의 `println`을 부른다. 명령 옆에 변수 이름이 없어도 되는 게 이렇게 스택으로 값을 주고받아서고, 그래서 스택 기반이라고 부른다.

## invokestatic은 왜 따로 있을까

호출 명령이 왜 `invokestatic`, `invokevirtual`, `invokespecial`로 나뉘냐는 질문에 이렇게 답했다.

> invokestatic은 런타임에 실제 타입을 봐야 함

`invokevirtual`은 객체가 필요해서라고도 했다. 둘의 근거를 맞바꿔 댄 셈이다. ( 생성자가 `invokespecial`이라는 것만 맞혔다. )

런타임 타입을 보는 건 `invokevirtual` 쪽이다. 위의 `invokevirtual #15`는 `System.out`에 실제로 들어 있는 객체의 클래스를 보고 어떤 `println`을 실행할지 고른다. `invokestatic`은 받는 객체가 아예 없다. 클래스 이름과 메서드 디스크립터만으로 부를 메서드가 정해진다.

`#13`, `#15` 같은 번호는 클래스 파일의 상수 풀 번호다. `javap -v`로 열면 이렇게 따라갈 수 있다.

```text
#13 = String             #14            // Hello, World!
#14 = Utf8               Hello, World!
```

`#13`이 문자열 상수고, 실제 글자는 `#14`에 있다.

다른 클래스로 이 번호 따라가기를 했을 때는 `#23`에서 `#28`까지는 갔는데 `(II)I`에서 막혔다. int 두 개를 받아 int를 돌려준다는 뜻이고, 이걸 메서드 디스크립터라고 부른다는 것도 그때 알았다.

클래스로더와 상수 풀 문제는 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)에 있다.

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

---
title: "for문 안에서 호출한 메서드는 어떻게 컴파일될까"
description: "main을 한 번밖에 안 부르니 인터프리터로 돌 거라고 답한 적이 있다. 이번엔 그 안에서 호출한 fee와 signup까지 컴파일 로그에서 찾아봤다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - JIT
  - JMH
---

`main`을 한 번만 호출하고 그 안에서 `for`문을 500만 번 돌린다. 『자바 최적화』 6장을 공부할 때 [6-02번에 적어 둔 문제](/books/keyword-study/03-jit-hardware/)다. 나는 `main`을 한 번밖에 안 부르니 인터프리터로 실행할 거라고 답했다.

컴파일 로그에 나온 `main @ 4`의 4가 반복문으로 다시 들어가는 위치라는 건 맞혔다. 그렇게 답해 놓고도 정작 `main`이 몇 번 불렸는지만 본 거다.

반복문 안에서 부르는 메서드 중에도 한 번만 호출하는 게 있으면 어떨까. 아래는 수수료를 천만 번 더하고 가입 축하금 500원을 한 번 빼는 예제다.

```java
public class Bill {
  static int fee(int n) {
    return n / 100;
  }
  static int signup() {
    return 500;
  }

  public static void main(
      String[] args) {
    long total = 0;
    for (int i = 0;
         i < 10_000_000; i++) {
      total += fee(i);
      if (i == 0) {
        total -= signup();
      }
    }
    System.out.println(total);
  }
}
```

`fee`는 천만 번, `main`과 `signup`은 한 번씩 호출한다. JIT 컴파일러가 이 중 어떤 메서드를 기계어로 바꿨는지 보려고 로그에서 `Bill::`이 들어간 줄을 추렸다.

```sh
javac Bill.java
java -Xbatch \
  -XX:+UnlockDiagnosticVMOptions \
  -XX:+PrintCompilation \
  -XX:+PrintInlining \
  Bill > bill.log
grep 'Bill::' bill.log
```

macOS의 Temurin 25.0.4.1에서 [`PrintCompilation`과 `PrintInlining`](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html)을 같이 켰다. `-Xbatch`로 백그라운드 컴파일은 껐다. 앞쪽 몇 줄에서 시간과 컴파일 번호, 바이트 수를 빼고 간격을 줄였다.

```text
   b  3  Bill::fee
   b  4  Bill::fee

%  b  3  Bill::main @ 4
     @ 12 Bill::fee inline
     @ 23 Bill::signup inline
   b  3  Bill::main
     @ 12 Bill::fee inline
     @ 23 Bill::signup inline
```

`PrintCompilation`이 찍은 첫 두 줄은 `fee`를 따로 컴파일한 기록이다. 3은 C1, 4는 C2의 컴파일 단계다. ( 저 숫자도 루프를 몇 번 돌았느냐로 읽은 적이 있다. )

그런데 `main` 아래에 `fee`가 또 있다. `signup`은 들여쓴 줄에만 두 번 나온다. 이게 `PrintInlining`의 출력이다. 두 줄 앞에 붙은 12와 23, `main` 뒤에 붙은 4를 바이트코드에서 찾아봤다.

```sh
javap -c Bill
```

```text
 4: iload_3
 5: ldc           #7   // 10000000
 7: if_icmpge     35
12: invokestatic  #8   // fee
18: iload_3
19: ifne          29
23: invokestatic  #14  // signup
29: iinc          3, 1
32: goto          4
```

`main`에서 몇 줄만 추렸다. 아래서부터 읽으면 `32: goto 4`가 있다. 바로 위에서 `i`를 1만큼 늘리고 4번으로 가서 `i`가 천만이 됐는지 다시 비교한다. 이렇게 한 바퀴 돌 때마다 `fee`를 새로 호출하지만 `main`은 처음에 한 번 호출한 게 아직 끝나지도 않았다.

HotSpot은 [이렇게 앞쪽으로 되돌아간 횟수](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compilationPolicy.cpp#L303-L323)도 센다. `main`이 한창 반복문을 돌고 있을 때 컴파일을 해 두면, 여태 더한 `total`과 현재의 `i`를 그대로 가지고 기계어로 나머지를 실행할 수 있다. 이게 OSR(On-Stack Replacement)이다. `%`가 붙은 `main @ 4`는 4번부터 이어 갈 때 쓸 코드고, 그 아래 `%`가 없는 `main`은 처음부터 호출할 때 쓸 코드다.

12와 23은 각각 `fee`와 `signup`을 부르는 위치였다. C1이 `main`을 컴파일하면서 `fee(i)`를 호출하는 자리에 `i / 100`을, `signup()` 자리에 500을 넣기로 했다. 이걸 인라이닝이라고 한다. 이 실행에서는 `signup`만 따로 컴파일한 기록은 없고, C1이 `main`을 컴파일한 두 곳에 다 `signup`이 들어갔다.

![main의 진입점은 달라도 signup을 호출하는 위치는 23번으로 같다.](./two-entries.svg)

`signup`을 실행한 횟수는 여전히 한 번이다. `19: ifne 29`에서 `i`가 0이 아니면 29번으로 건너뛴다. 두 바퀴째부터는 23번을 지나지도 않는다.

인라이닝을 막으면 `signup`을 따로 컴파일하는지도 확인해 봤다.

```sh
rule=dontinline,Bill::signup
java -Xbatch \
  -XX:+UnlockDiagnosticVMOptions \
  -XX:+PrintCompilation \
  -XX:+PrintInlining \
  -XX:CompileCommand="$rule" \
  Bill > separate.log
grep 'Bill::signup' separate.log
tail -1 bill.log
tail -1 separate.log
```

23번 두 곳에 `failed to inline: disallowed by CompileCommand`가 찍혔다. 이때도 `signup`을 따로 컴파일한 줄은 없고 합계는 두 번 다 `499994999500`이다. 처음에 `PrintCompilation`만 켰으면 `signup`을 인라인했을 때나 막았을 때나 그 이름은 한 줄도 못 봤을 거다. 어떤 메서드를 인라인할지는 JVM과 실행 조건에 따라 달라진다.

## 수수료 계산 한 건에 걸리는 시간

처음 로그를 조금 더 내려가면 C2가 `main`을 컴파일할 때도 `@ 12 Bill::fee (5 bytes) inline (hot)`이 나온다. 처음 두 줄만 보면 `fee`를 따로 컴파일해 뒀으니 그걸 계속 호출할 것 같은데, 인라인한 뒤에는 나눗셈까지 `main`의 일부로 최적화할 수 있다.

`for`문 앞뒤에서 `System.nanoTime()`으로 잰 시간을 천만으로 나누면 처음에 인터프리터로 실행한 시간도, 중간에 컴파일을 기다린 시간도 들어간다. 덧셈까지 같이 재는 게 마음에 걸려서 `total += fee(i);`를 `fee(i);`로 바꾸면 더 곤란하다. 나눗셈을 해 놓고 결과를 아무 데도 안 쓰니 컴파일러가 계산을 통째로 없애도 된다. 입력을 `fee(1000)`으로 고정하면 계산 결과인 10으로 바꿔도 되고.

[OpenJDK의 JMH 벤치마크 예제](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_08_DeadCode.java)에서 계산한 값을 굳이 `return`하는 이유다. [JMH](https://github.com/openjdk/jmh)가 그 값을 받아 쓴다. 결과가 여러 개면 각각 `Blackhole.consume`에 넘길 수 있다.

수수료 계산식 두 개를 비교한다면 입력은 JMH 상태 객체의 필드에서 읽고 한 건만 계산해 반환하면 된다. [반복](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_11_Loops.java)은 JMH에 맡기고 같은 분포의 입력으로 예열과 측정을 나눠 새 JVM에서도 반복한다. 여기서는 두 식의 성능을 재보진 않았다.

정산이 몇 시에 끝나느냐가 궁금하면 저 `for`문을 그대로 두고 같은 거래 묶음을 넣어서 합계가 나올 때까지 잰다. 매번 JVM을 새로 띄우는 배치라면 처음에 JVM이 뜨는 시간도 정산 시간에 들어간다.

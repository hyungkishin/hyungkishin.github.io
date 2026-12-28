---
title: "천만 번 도는 for문 안에서 딱 한 번 불린 메서드"
description: "컴파일 목록에 없는 signup이 main 안에는 있다. javap로 찾은 23번에서 인라인 기록을 읽고, 수수료 한 건을 재겠다며 만든 루프를 다시 본다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - JIT
  - JMH
---

가입 축하금 500원을 천만 번 주면 큰일 난다. ( 50억이다. )

가상의 정산 코드를 하나 만들었다. 수수료는 매번 더하고 축하금은 맨 처음 한 번만 뺀다. 둘 다 똑같이 `for` 안에 넣었다.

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

JIT 컴파일러가 자주 실행하는 코드를 기계어로 바꾼다는데, 그럼 여기서 자주 실행한 건 뭘까. `fee`는 천만 번, `signup`은 한 번. 둘을 호출한 `main`도 한 번이다.

macOS의 Temurin 25.0.4.1에서 `Bill.java`를 컴파일하고 HotSpot이 컴파일한 메서드만 추렸다. `-Xbatch`로 백그라운드 컴파일을 껐다. 이 실행에서 걸린 시간은 비교에 쓰지 않는다.

```sh
javac Bill.java
java -Xbatch \
  -XX:+UnlockDiagnosticVMOptions \
  -XX:+PrintCompilation \
  -XX:+PrintInlining \
  Bill > bill.log
grep '^[0-9].*Bill::' bill.log
```

처음 두 메서드가 등장하는 줄에서 시간과 일련번호를 덜어 내고 간격을 줄였다. [출력 옵션](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html) 중 `PrintCompilation`이 남긴 줄이다.

```text
   b  3   Bill::fee (5 bytes)
   b  4   Bill::fee (5 bytes)
%  b  3   Bill::main @ 4 (43 bytes)
```

`signup`은 따로 컴파일한 줄이 없다. 한 번만 불렀으니 그럴 만도 하다.

그럼 `main`은..?

## 4로 돌아간 건 누구지

```sh
javap -c Bill
```

`main`의 명령 몇 개만 주석을 줄여서 옮겼다.

```text
 4: iload_3
12: invokestatic  #8   // fee
23: invokestatic  #14  // signup
29: iinc          3, 1
32: goto          4
```

맨 밑에 4가 또 있다. `i`를 1 늘리고 조건을 보러 갈 때마다 `main` 안에서 32번 명령이 4번으로 돌아간다. 방금 실행하고 온 `fee`나 `signup`에는 이 점프가 없다.

HotSpot은 메서드에 들어온 횟수 외에 [이렇게 뒤로 뛴 횟수도 센다](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compilationPolicy.cpp#L303-L323). `main`을 다시 부르길 기다리면 이 프로그램은 그냥 끝나 버린다. 그래서 실행 도중에 기계어로 갈아탈 수 있게 컴파일한다. 이게 OSR(On-Stack Replacement)이고, 위의 `%`가 그 표시다. `@ 4`가 가리키는 곳이 바로 조건을 보러 돌아갔던 자리다.

그런데 아까 쓴 `grep`이 참 절묘하다. 숫자로 시작하는 줄만 골랐다. 같이 켜 둔 `PrintInlining`의 출력은 들여쓰기가 돼 있다. 이번엔 이름만 찾아서 공백을 줄였다.

```sh
grep 'Bill::signup' bill.log
```

```text
@ 23 Bill::signup (4 bytes) inline
@ 23 Bill::signup (4 bytes) inline
```

한 번 불렀는데 두 줄이다.

![main에 들어오는 지점과 루프의 4번 지점에서 시작하는 두 컴파일 기록에 23번 signup이 각각 들어 있다.](./two-entries.svg)

`bill.log`에서 들여쓴 두 줄의 윗부분을 따라가면 하나는 `% ... 3 Bill::main @ 4`, 다른 하나는 `3 Bill::main`이다. 3은 HotSpot의 C1 컴파일 단계다. C1이 `main`을 두 가지 진입점으로 컴파일하면서 23번 호출 자리에 `signup`의 본문을 넣기로 한 기록이다. 이걸 인라이닝이라고 한다.

그렇다고 축하금을 한 번 더 줬을까? 이미 `i`가 0을 지났는데 4번에서 갈아탄들 `if`를 통과할 수가 없다. 인라인 결정만 보고 그 경로를 실제로 탔다고 할 수 없는 이유다. JVM 버전과 실행 조건에 따라 인라인 결정이나 출력 순서는 달라질 수 있다.

이번엔 딱 저 자리에서 본문을 못 넣게 해 봤다.

```sh
rule=dontinline,Bill::signup
java -Xbatch \
  -XX:+UnlockDiagnosticVMOptions \
  -XX:+PrintCompilation \
  -XX:+PrintInlining \
  -XX:CompileCommand="$rule" \
  Bill > separate.log
grep Bill::signup separate.log
tail -1 separate.log
```

이번엔 같은 23번에 `failed to inline: disallowed by CompileCommand`가 찍혔다. 따로 컴파일한 `signup`은 두 번 다 없었다. 합계도 두 번 다 `499994999500`이다. 처음에 골라 본 목록만 갖고는 둘을 구분할 수가 없다.

## 그럼 천만으로 나누면 수수료 한 건인가

`fee`는 매번 불렀으니 얘는 괜찮을까. `bill.log`에서 `@ 12`를 찾아보면 얘도 `inline (hot)`이 있다. 따로 컴파일한 `fee`가 두 줄이나 있었는데도.

여기다 `System.nanoTime()`을 앞뒤로 붙이고 천만으로 나누면 처음엔 인터프리터로 돌던 시간, 컴파일을 기다린 시간, 나중엔 호출조차 따로 안 하는 구간까지 한데 섞인다. 그나마 이 코드는 합계를 출력한다. 수수료만 깨끗하게 재겠다고 `total +=`도 떼고 `fee(i);`만 남기면? 이 나눗셈은 결과를 버려도 프로그램에서 달라지는 게 없다. JIT이 계산째 없애도 된다. 매번 `fee(1000)`을 더하게 바꾸면 아예 10으로 바꿔 둘 수도 있고.

시계가 틀렸으면 바꾸면 되겠는데, **재려고 한 일이 없어져도 된다니.**

수수료 식 두 개 중 어느 쪽이 싼지 궁금하면 [JMH](https://github.com/openjdk/jmh)를 쓴다. 벤치마크 메서드에서 한 건만 계산하고 값을 반환해 JMH가 결과를 쓰게 한다. 반환값이 여럿이면 JMH의 `Blackhole.consume`에 넘겨도 된다. 입력은 상수로 박지 않고 벤치마크 상태의 필드에서 읽는다. 같은 입력 분포로 두 식을 비교하되, 예열과 측정을 나누고 새 JVM에서도 반복한다. 직접 반복문을 둘렀을 때 어떤 일이 생기는지는 OpenJDK의 [루프 예제](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_11_Loops.java)와 [버린 반환값 예제](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_08_DeadCode.java)에 나온다.

궁금한 게 정산이 몇 시에 끝나느냐면 아예 저 나눗셈을 안 잰다. 같은 거래 묶음을 두 버전에 넣고, 다 처리해서 합계가 나올 때까지 잰다. 매번 새 JVM을 띄우는 배치라면 이번엔 시작 시간도 빼면 안 된다.

그때도 제일 먼저 볼 건 합계다. 500원 한 번 뺐나.

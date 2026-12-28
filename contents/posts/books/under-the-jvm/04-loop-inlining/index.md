---
title: "for문 안에서 부른 메서드도 따로 컴파일할까"
description: "가입 축하금은 한 번만 뺐는데 컴파일 로그에는 signup이 두 번 나온다. 둘 다 main 밑에, 똑같이 23번에 있다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - JIT
  - JMH
---

가입 축하금 500원을 한 번만 빼 주려고 `if (i == 0)`까지 걸어 놨는데 컴파일 로그를 보니 `signup`이 두 번 나온다. 그것도 똑같이 23번에.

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

수수료 계산하는 `fee`야 천만 번을 부른다 쳐도 `signup`은 `main`하고 똑같이 한 번이다.

```sh
javac Bill.java
java -Xbatch \
  -XX:+UnlockDiagnosticVMOptions \
  -XX:+PrintCompilation \
  -XX:+PrintInlining \
  Bill > bill.log
grep 'Bill::' bill.log
```

macOS에서 Temurin 25.0.4.1로 돌렸다. `-Xbatch`로 백그라운드 컴파일을 끄고 [`PrintCompilation`하고 `PrintInlining`](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html)을 같이 켰다. 앞부분에서 시간, 컴파일 번호, 바이트 수 등을 생략하고 옮겼다.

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

맨 위 두 줄은 HotSpot의 JIT 컴파일러가 `fee`를 따로 기계어로 만든 거다. 3은 C1, 4는 C2다. ( 나는 저 4를 루프를 네 번 탔다고 읽은 적도 있다. )

따로 컴파일한 `fee`가 `main` 밑에 또 있다. 이번에는 `signup`이랑 나란히 `inline`이라고 돼 있다. `main @ 4`의 4가 `main`의 바이트코드 위치니까 12하고 23도 거기서 찾으면 되겠다.

```sh
javap -c Bill
```

`fee`는 이게 다다.

```text
static int fee(int);
 0: iload_0
 1: bipush        100
 3: idiv
 4: ireturn
```

`main`에서는 반복문 부분만 추렸다.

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

`fee`에도 4번이 있다. 여기는 `ireturn`이라 나눗셈한 값을 돌려주고 끝이고, `main`은 `i`를 하나 늘려 놓고 32번에서 도로 4번으로 간다. [500만 번을 도는 `main`](/books/keyword-study/03-jit-hardware/)도 한 번 불렀으니 끝까지 인터프리터로 돌 거라고 했는데, 나는 그 한 번만 세고 저 `goto 4`를 몇 번 타는지는 빼먹었다. 정작 천만 번 부르는 `fee` 안에는 `for`문이 있지도 않은데.

레코드마다 `handle(record)`를 부를 때 `handle`은 왜 일반 컴파일 대상이냐는 질문에는 "일반 메서드라 메서드 영역에 있어서"라고 답했다. `main`의 바이트코드도 거기 있는데. 이 예제의 `fee`처럼 부른 횟수가 많아서다.

`main`은 한 번만 불러도 HotSpot이 [뒤에서 앞으로 점프한 횟수도 센다](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compilationPolicy.cpp#L303-L323). 중간에 컴파일이 끝나면 여태 더한 `total`과 그때의 `i`를 가지고 기계어로 4번부터 마저 돌 수 있다. 이게 OSR(On-Stack Replacement)이고 로그에 `%`가 붙은 `main @ 4`가 이때 쓸 코드다. 바로 밑에 `%` 없이 `main`만 있는 건 처음부터 호출할 때 쓴다.

## signup을 부르는 23번

12번에서 `fee`를, 23번에서 `signup`을 호출한다. C1이 `main`을 컴파일하면서 저 자리에 각각 `i / 100`하고 `500`을 넣기로 했다. 이걸 인라이닝이라고 한다. 같은 `main`을 OSR용으로 한 번, 처음부터 호출할 때 쓰려고 또 한 번 컴파일하면서 두 번 다 23번에 500을 넣은 거다.

![C1이 만든 두 main에서 signup을 인라인한 위치](./two-entries.svg)

두 번째 바퀴부터는 19번에서 바로 29번으로 건너뛴다. `i`가 0이 아니니까. 23번에 뭘 넣어 놨든 가입 축하금을 또 빼 줄 일은 없다.

`fee`는 따로 컴파일한 게 맨 위에 있었는데 `signup`은 아무리 내려가도 `main` 밑에만 있다. 인라인을 못 하게 해 봤다.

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

두 군데 다 `failed to inline: disallowed by CompileCommand`로 바뀌었다. 그래도 `signup`을 따로 컴파일한 줄은 없다. 결과는 둘 다 `499994999500`. `PrintCompilation`만 켜고 이름을 찾았으면 두 번 다 `signup`은 못 봤을 거다.

## fee 한 번에 얼마나 걸리나

처음 로그에서 C2가 `main`을 컴파일한 데까지 내려가면 `@ 12 Bill::fee (5 bytes) inline (hot)`이 있다. `fee` 한 번 호출하는 시간을 재겠다고 저 `for`문 앞뒤에 시간을 찍으면 좀 이상해진다. 한참 돌고 나면 메서드를 호출할 자리에 나눗셈이 들어가 버리는데. 어디까지 인라인할지는 실행할 때마다 달라질 수 있다.

`System.nanoTime()`으로 앞뒤를 재고 천만으로 나누면 처음에 인터프리터로 돈 시간에다 컴파일을 기다린 시간까지 천만으로 나누게 된다. 덧셈이라도 빼고 재겠다고 `total += fee(i);`에서 `fee(i);`만 남기면 계산하고 버리는 값이라 나눗셈까지 없어질 수 있다. 매번 `fee(1000)`을 넣어 주면 아예 10으로 바꿔도 되고.

[OpenJDK의 예제](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_08_DeadCode.java)를 보면 벤치마크 메서드가 계산한 값을 `return`한다. 호출하는 쪽인 [JMH](https://github.com/openjdk/jmh)가 받아서 쓴다. 값이 여러 개면 하나씩 `Blackhole.consume`에 넘긴다. 수수료 계산식끼리 비교할 거면 같은 분포의 입력을 JMH 상태 객체의 필드에서 읽어 한 건 계산해서 돌려주고, [반복](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_11_Loops.java)은 JMH에 맡기면 되겠다. 예열하고 재는 구간을 나누고 새 JVM을 띄워서도 반복한다. 여기서 JMH로 시간을 재 보진 않았다.

정산 배치가 얼마나 걸리느냐고 하면 저 `for`문을 도로 넣겠다. 똑같은 천만 건을 넣어 놓고 저 맨 밑에 `499994999500`이 찍힐 때까지가 궁금하니까. 배치 돌릴 때마다 JVM을 띄운다면 띄우는 시간도 포함해서.

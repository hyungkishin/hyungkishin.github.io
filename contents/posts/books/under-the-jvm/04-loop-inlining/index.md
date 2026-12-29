---
title: "한 번 부른 main을 C1이 두 번 컴파일했다"
description: "천만 번 부른 fee는 따로 컴파일도 하고 main에다 집어넣기도 했다. 딱 한 번 부른 signup은 main 밑에만 두 번 나온다. 둘 다 23번이다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - JIT
  - JMH
---

`for`문 안에서 메서드를 부르면 그 메서드까지 루프를 돈다고 봐야 하나. 수수료를 천만 건 계산하면 `fee`를 천만 번 부르긴 하는데, 막상 `fee`에 들어가 보면 나누기 한 번 하고 끝이다.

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

`signup`도 같은 `for`문 안에 써 놨는데 가입 축하금 500원은 첫 건에서만 빼 주니까 딱 한 번 부른다. `main`하고 호출 횟수가 같다.

```sh
javac Bill.java
java -Xbatch \
  -XX:+UnlockDiagnosticVMOptions \
  -XX:+PrintCompilation \
  -XX:+PrintInlining \
  Bill > bill.log
grep 'Bill::' bill.log
```

macOS의 Temurin 25.0.4.1에서 `-Xbatch`로 백그라운드 컴파일을 껐다. [`PrintCompilation`하고 `PrintInlining`](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html)을 같이 켜서 나온 로그 앞부분이다. 시간하고 컴파일 번호, 메서드 크기 등은 뺐다.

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

처음 두 줄은 JIT 컴파일러가 `fee`를 따로 컴파일한 거다. 3단계에서 C1이 한 번, 4단계에서 C2가 한 번. [저 4를 보고 루프를 네 번 탔다고 읽은 적이 있다](/books/keyword-study/03-jit-hardware/). ( `fee`에는 `for`문이 있지도 않은데. )

C1이 컴파일한 `main`이 두 줄인데 하나는 `%`가 앞에 붙고 뒤에 `@ 4`가 더 있다. 두 줄 다 그 밑으로 `fee`하고 `signup`을 하나씩 달고 있다. `@` 뒤에 붙은 숫자만 보면 4, 12, 23이다.

```sh
javap -c Bill
```

```text
static int fee(int);
 0: iload_0
 1: bipush        100
 3: idiv
 4: ireturn
```

`fee`에서 4번은 값을 리턴하는 데다. 12번, 23번은 아예 없다. `main`을 열어 `for`문 있는 데를 보면 셋 다 나온다.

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

## 32번에서 4번으로

`i`가 천만보다 작으면 12번에서 `fee`를 부른다. 계산하고 돌아와서 맨 밑에 가면 `i`를 하나 올리고 4번으로 간다. 다음 건 수수료를 계산할 때도 `fee`엔 새로 들어간다. `main`은 여태 처음 들어온 데서 못 나갔고.

다른 예제에서 한 번 호출하고 500만 바퀴 도는 `main`을 끝까지 뭘로 실행하냐고 했을 때 나는 인터프리터라고 했다. 한 번밖에 안 불렀으니까. 레코드마다 `handle(record)`를 부르는 예제에선 `handle`이 일반 컴파일 대상인 건 맞혔다. 이유를 "일반 메서드라 메서드 영역에 있어서"라고 했다. `main`의 바이트코드도 거기 있는데.

`handle`이나 여기 `fee`나 매번 새로 부르니 컴파일해 두면 다음에 들어올 때부터 쓸 수 있다. `main`은 다음번이 없다. 지금 돌고 있는 걸 중간에 바꿔 줘야 나머지 수수료라도 그걸로 계산할 텐데 처음부터 들어가면 여태 더해 놓은 `total`부터 0이 된다.

HotSpot은 [호출 횟수 외에 뒤로 점프한 횟수도 센다](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compilationPolicy.cpp#L303-L323). 32번에서 4번으로 가는 게 그거다. 돌던 중에 컴파일한 코드로 옮겨 가서 그때의 `i`하고 `total`을 가지고 4번부터 마저 돌 수 있다. 이게 OSR(On-Stack Replacement)이다. 로그의 `%`가 붙은 `main @ 4`가 그 용도고 아래 `main`은 처음부터 들어올 때 쓸 코드다.

## 23번은 두 군데 다 있다

![하나뿐인 main의 23번 호출을 C1이 OSR 진입용 코드와 일반 진입용 코드에 각각 인라인했다.](./two-entries.svg)

`main`을 컴파일하면서 12번에선 `fee`에 갔다 올 것 없이 그 자리에 나눗셈을 넣고, 23번엔 `signup`이 리턴할 500을 넣으면 된다. 이걸 인라이닝이라고 한다. C1이 만든 `main` 두 벌을 각각 보다 보니 `@ 23 Bill::signup inline`도 두 번 본 거다.

실제로 500원을 몇 번 빼 줬는지는 23번보다 위에 있는 `19: ifne 29`에서 갈린다. `i`가 0이 아니면 29번까지 건너뛴다. 두 번째 바퀴부터는 23번에 올 일이 없었다. OSR로 옮겨 갈 때쯤이면 가입 축하금은 진작 빼 줬겠다.

그러고 보니 `fee`는 제 이름으로 컴파일한 게 있는데 `signup`은 `main` 밑에서만 봤다. 아예 집어넣지 말라고 해 봤다.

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

두 줄 다 `failed to inline: disallowed by CompileCommand`로 바뀌었다. 그래도 `signup`을 따로 컴파일한 줄은 안 생겼다. 두 번 돌려서 맨 밑에 찍힌 금액은 똑같이 `499994999500`이었다.

## 수수료 한 건에 걸린 시간

처음 돌린 `bill.log`를 조금 더 내리면 C2가 `main`을 컴파일할 때 `@ 12 Bill::fee (5 bytes) inline (hot)`이라고 찍었다. `fee`를 호출하는 데 몇 ns 걸리나 재겠다고 `for`문 위아래에 `System.nanoTime()`을 썼으면 뭘 잰 셈일까.

처음엔 인터프리터로 돌고 `-Xbatch`까지 줬으니 컴파일을 기다리는 시간도 들어간다. 한참 뒤에는 `fee`를 부르러 가지도 않고 나눗셈을 했다. 이걸 다 합쳐서 천만으로 나눠도 호출 한 번에 든 시간은 안 나온다.

그럼 다른 건 다 빼고 `fee(i);`만 남기면 되겠다 싶지만 이번엔 계산한 걸 아무 데도 안 쓴다. 나눗셈까지 빼 버려도 되는 코드다. 입력을 `fee(1000)`으로 고정하면 그냥 10을 갖다 써도 되고.

[OpenJDK 예제](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_08_DeadCode.java)에서 벤치마크 메서드 끝에 `return`이 붙어 있는 이유다. 메서드 밖에서 [JMH](https://github.com/openjdk/jmh)가 그 값을 받아 쓴다. 여러 개면 `Blackhole.consume`에 하나씩 넘길 수도 있다. 수수료 계산식 두 개를 비교할 거면 JMH 상태 객체에서 같은 분포의 금액을 꺼내 한 건 계산한 값을 돌려주겠다. [반복](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_11_Loops.java)하고 예열하는 일, 새 JVM을 띄워서 또 재는 일은 JMH에 맡기고. 여기선 JMH로 시간을 재진 않았다.

배치가 몇 시에 끝나냐고 물어보면 얘기가 달라진다. 그때는 덧셈도 못 빼고 첫 건에 500원 깎아 주는 것도 못 뺀다. 매번 JVM부터 띄워서 정산하는 배치면 띄울 때부터 `499994999500`이 찍힐 때까지 다 정산하는 데 든 시간이다.

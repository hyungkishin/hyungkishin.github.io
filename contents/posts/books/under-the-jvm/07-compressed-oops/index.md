---
title: "힙을 33g로 늘려도 Object[1]은 24바이트였다"
description: "빈 배열은 16바이트, 한 칸짜리는 24바이트였다. 참조를 압축해도 이 둘은 똑같길래 한 칸씩 재는 대신 백만 칸을 한꺼번에 쟀다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - 메모리
  - Compressed Oops
---

힙을 31기가 줬을 때하고 33기가 줬을 때하고 어느 쪽에 객체가 더 많이 들어갈까. 나는 31기가 쪽일 수도 있다고 했다. 32기가를 넘기면 참조 하나가 4바이트에서 8바이트로 늘어난다고 생각해서다.

참조 하나면 `Object[1]` 크기에서 `Object[0]` 크기를 빼 보면 되겠다. 31기가 줬을 땐 4가 남고 33기가 줬을 땐 8이 남아야 할 거다.

[표 두 장 팔 때](/books/under-the-jvm/05-gc-roots/)도 `new Ticket[2]`로는 표를 한 장도 안 만들었다. 표 들어갈 자리만 두 개 잡아 놨다. 여기서도 `new Object()`는 한 번도 안 했다.

```java
import java.lang.instrument.*;

public class Slots {
  public static void premain(
      String args,
      Instrumentation vm) {
    Object[] samples = {
      new Object[0], new Object[1],
      new Object[1_000_000],
      new byte[1_000_000]
    };
    for (var sample : samples) {
      long bytes =
          vm.getObjectSize(sample);
      System.out.println(bytes);
    }
  }

  public static void main(
      String[] args) {}
}
```

`main`이 텅 비었다. 자바 에이전트로 띄워서 `main`에 들어가기 전에 `premain`에서 다 재 버린다. [`getObjectSize`](https://docs.oracle.com/en/java/javase/25/docs/api/java.instrument/java/lang/instrument/Instrumentation.html#getObjectSize(java.lang.Object))가 넘겨받은 객체 하나에 얼마가 드는지 바이트로 어림해서 돌려준다. `samples` 통째로 넘기면 배열 네 개를 가리키는 바깥 배열 크기만 나오니 하나씩 꺼내서 넘겼다.

```sh
javac Slots.java
printf 'Premain-Class: Slots\n' \
  > agent.mf
jar cfm slots.jar agent.mf \
  Slots.class
```

```sh
java -Xms64m -Xmx31g -XX:+UseG1GC \
  -XX:+PrintFlagsFinal \
  -javaagent:slots.jar \
  Slots > sizes.log
grep ObjectAlignmentInBytes sizes.log
grep UseCompressedOops sizes.log
tail -4 sizes.log
```

macOS에서 64비트 Temurin 25.0.4.1에 G1을 썼다. `-Xms64m`은 두고 `-Xmx`만 31g, 32g, 33g로 바꿔 가며 하나씩 띄웠다. 다 채울 일은 없어도 가상 주소 공간은 그만큼 예약할 수 있어야 한다.

`ObjectAlignmentInBytes`는 셋 다 8, `UseCompressedOops`는 31g에서만 `true`였다. 32g하고 33g는 맨 밑 네 줄까지 똑같이 나와서 한 칸에 썼다. 단위는 바이트다.

| 배열 | 31g | 32g, 33g |
| --- | ---: | ---: |
| Object[0] | 16 | 16 |
| Object[1] | 24 | 24 |
| Object[100만] | 4,000,016 | 8,000,016 |
| byte[100만] | 1,000,016 | 1,000,016 |

24에서 16을 빼면 양쪽 다 8이다. 왼쪽은 분명히 `UseCompressedOops`가 `true`였는데.

세 번째 줄에서 첫 줄을 빼면 왼쪽은 400만, 오른쪽은 800만이다. 그걸 백만으로 나누니까 그제야 4하고 8이 나온다. `byte[]`는 한 칸에 참조를 넣을 일이 없으니 양쪽 다 백만 바이트 늘었고.

## 한 칸짜리에서 안 보인 4바이트

31g 쪽에서 16에 4를 더했다. 20바이트만 쓰고 그다음에 바로 붙여서 객체를 하나 더 만들면 그 객체는 8의 배수에서 시작을 못 한다. 아까 `ObjectAlignmentInBytes`가 8이었다. 4바이트를 비워 놓고 24까지 가야 한다. 33g 쪽은 거기까지 참조가 다 쓰고 있는 거고.

백만 칸짜리도 한 칸마다 저렇게 4바이트씩 띄워 놨으면 800만이 나왔겠다. 다음 객체가 시작할 때 맞추면 되니까 한 배열 안에선 4바이트씩 붙여 넣는다. 400만은 8로도 나눠떨어져서 끝에 남길 것도 없다.

[HotSpot에서 객체를 가리키는 포인터를 oop](https://docs.oracle.com/en/java/javase/25/vm/java-hotspot-virtual-machine-performance-enhancements.html)(ordinary object pointer)라고 한다. 64비트짜리 주소를 32비트에다 어떻게 다 집어넣나 했는데 가만 보니 방금 20바이트째에다 객체 하나 만들려는 것도 안 된다고 했다. 21, 22, 23도 안 된다.

기준 주소부터 세서 24바이트 뒤에 객체가 하나 있다고 치자. 8바이트씩밖에 못 가니까 24 대신 3만 써 놔도 그 자리를 찾을 수 있다.

![8바이트씩 세 번 가면 기준 주소에서 24바이트 떨어진 객체가 나온다.](./eight-byte-steps.svg)

[주소를 푸는 코드](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/compressedOops.inline.hpp)에선 그 3을 왼쪽으로 3비트 민다. 8을 곱했으니 다시 24가 된다. 거기에 기준 주소를 더한다. 0은 `null`로 따로 처리한다. ( 그림에 24라고 쓴 건 기준 주소에서 얼마나 떨어졌나 하는 얘기다. 한 칸짜리 배열을 재서 나온 24하고는 상관없다. )

## 32기가를 ‘넘기면’

[나는 32기가를 넘기면 풀린다고 했는데](/books/keyword-study/02-jvm-gc/) 딱 32g 줬을 때도 벌써 풀렸다. 처음에 힙은 셋 다 64메가로 시작했다. 아직 1기가도 안 썼을 때부터 최대 얼마까지 늘려 달라고 했느냐에 따라 한 칸 크기가 달랐다.

32비트로 1바이트씩 세면 2³²바이트니까 4GiB, 8바이트씩 세면 32GiB다. 여기까진 딱 맞는다. [HotSpot이 압축할 수 있는 최대 힙을 구하는 데](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/runtime/arguments.cpp#L1411-L1442) 가 보니 여기서 뭘 또 뺀다.

```cpp
LP64_ONLY(return OopEncodingHeapMax
  - displacement_due_to_null_page);
```

힙 앞에 널 페이지를 둘 자리도 저 안에 들어가야 한다. 페이지 크기를 힙 정렬 단위에 맞춰 올림한 만큼 빼고 나면 힙만 32GiB 달라는 건 안 된다. 31g에서 얼마를 더 줬을 때 처음 풀리는지까지는 안 재 봤다.

그럼 8바이트씩 가던 걸 16바이트씩 가게 하면 같은 32비트로 두 배 멀리까지 갈 수 있겠다. 33g로 두고 정렬만 바꿔 봤다.

```sh
java -Xms64m -Xmx33g -XX:+UseG1GC \
  -XX:ObjectAlignmentInBytes=16 \
  -XX:+PrintFlagsFinal \
  -javaagent:slots.jar \
  Slots > aligned.log
grep UseCompressedOops aligned.log
tail -4 aligned.log
```

이번엔 `UseCompressedOops`가 `true`다. 아까 한 칸 늘렸을 때 24가 찍혔던 게 두 번째 줄이다.

```text
16
32
4000016
1000016
```

32 빼기 16. 참조를 4바이트로 줄여 놨는데 한 칸 늘리는 데 16바이트가 들었다. 이번에도 16에 4를 더해 20까지 쓰고 그다음 16의 배수를 찾으니 32다. 한 칸 넣는다고 12바이트를 비워 놨다.

맨 처음 질문에 무슨 객체를 넣을 거냐는 얘기가 빠졌다. 기본 정렬로 한 칸짜리 배열만 만들 거면 31g하고 33g에서 둘 다 하나에 24바이트다. `byte[]`도 위에서 잰 걸로는 한쪽이 손해 볼 일이 없다.

33g끼리만 봐도 그렇다. 정렬을 16으로 바꿔서 `Object[1_000_000]`을 하나 만들면 8,000,016바이트가 4,000,016바이트로 줄어든다. 똑같이 백만 칸을 쓴다고 `Object[1]`을 백만 개 만들면 하나에 24바이트 하던 게 32바이트다. 배열에만 800만 바이트가 더 들어간다.

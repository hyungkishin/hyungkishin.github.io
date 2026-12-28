---
title: "최대 힙을 32g로 주면 압축 참조를 쓸 수 있을까"
description: "31g와 33g를 비교하면서 32GB를 넘기면 압축 참조가 꺼진다고 적었다. 정작 32g로 실행했을 때 UseCompressedOops는 이미 false였다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - 메모리
  - Compressed Oops
---

힙이 31GB일 때와 33GB일 때 어느 쪽이 객체를 더 많이 담을 수 있을까. [키워드 학습 4-05번](/books/keyword-study/02-jvm-gc/)에 내가 적어 놓은 답이다.

> 31GB일 수 있다. 32GB를 넘기면 압축이 꺼져서 참조가 8바이트가 되기 때문이다.

‘넘기면’이라고 써 놨는데 정작 32일 때가 빠져 있다. macOS에서 64비트 Temurin 25.0.4.1로 G1을 쓰고 `-Xmx`를 바꿔 가며 확인한 값이다.

| 최대 힙 | UseCompressedOops |
| --- | --- |
| 31g | true |
| 32g | false |
| 33g | false |

32g에서도 꺼져 있다. 세 번 다 `-Xms`는 64m였다. 실제로 32기가를 채울 때까지 갈 것도 없이 JVM을 띄울 때 최대 힙을 얼마로 줬느냐에 따라 달라진다.

## 32라는 숫자

[HotSpot에서 oop](https://docs.oracle.com/en/java/javase/25/vm/java-hotspot-virtual-machine-performance-enhancements.html)는 ordinary object pointer의 약자다. 자바 객체를 가리키는 포인터다. 64비트 주소를 그대로 쓰면 8바이트가 든다. 위에서 `true`였던 31g에서는 객체 배열에 참조 하나를 4바이트로 저장한다.

4바이트는 32비트니까 1바이트씩 주소를 매기면 2³²바이트, 4GiB까지다. 32GiB의 8분의 1이다.

위 JVM의 `ObjectAlignmentInBytes` 값은 8이다. 객체의 시작 주소가 8의 배수라는 얘기다. 기준 주소에서 24바이트 떨어진 곳을 가리키려면 8바이트 단위로는 숫자 3을 저장하면 된다. 25, 26, 27바이트 떨어진 자리에 객체가 시작할 일은 없으니까.

![8바이트로 정렬된 객체의 주소를 계산하는 예. 압축한 값 3에 8을 곱하고 기준 주소를 더한다.](./eight-byte-steps.svg)

이렇게 압축한 참조로 주소를 구할 때 HotSpot은 [값을 왼쪽으로 3비트 밀고 기준 주소를 더한다.](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/compressedOops.inline.hpp) 3비트 미는 게 8을 곱하는 연산이다. 0은 `null`로 따로 처리한다.

여기까지 계산하면 `2³² × 8바이트 = 32GiB`다. 계산대로면 딱 32g까지는 될 것 같은데, [HotSpot이 최대 힙 크기를 구하는 함수](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/runtime/arguments.cpp#L1411-L1442)의 반환식에 뺄셈이 하나 더 있다.

```cpp
LP64_ONLY(return OopEncodingHeapMax
  - displacement_due_to_null_page);
```

힙 앞에 널 페이지를 둘 공간이 필요해서 페이지 크기를 힙 정렬 단위에 맞춰 올림한 만큼 뺀다. 32GiB 안에 이 공간과 힙이 같이 들어가야 하니 최대 힙만 32GiB를 달라고 하면 모자란다. 31g와 32g 사이 어디까지 되는지는 위 세 번의 실행으로는 알 수 없다.

## 길이가 1인 배열과 100만인 배열

배열에 들어가는 참조 크기를 보려고 `Object[]`를 썼다. [5편의 `seats`](/books/under-the-jvm/05-gc-roots/)도 두 칸을 다 비우고 나면 각 칸에 `null`이 들어 있다. 그래도 나중에 다른 객체를 가리킬 자리는 두 칸 다 필요하다.

자바 에이전트가 받는 [`Instrumentation`의 `getObjectSize`](https://docs.oracle.com/en/java/javase/25/docs/api/java.instrument/java/lang/instrument/Instrumentation.html#getObjectSize(java.lang.Object))는 JVM이 추정한 객체 하나의 크기를 바이트로 돌려준다. 배열을 넘기면 그 배열이 가리키는 객체들의 크기까지 더하지는 않는다. `Slots.java`의 `main`이 비어 있는 건 그 전에 에이전트의 `premain`에서 다 찍기 때문이다.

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

가상 주소 공간을 크게 예약하니 여유가 있는 64비트 환경에서 하나씩 실행한다. `-Xmx31g`를 32g, 33g로 바꿔 가며 출력한 `Object[]` 크기다. 32g와 33g는 네 줄이 다 같아서 같이 적었다. 단위는 바이트다.

| 배열 길이 | 31g | 32g와 33g |
| --- | ---: | ---: |
| 0 | 16 | 16 |
| 1 | 24 | 24 |
| 100만 | 4,000,016 | 8,000,016 |

`Object[1]` 크기에서 `Object[0]` 크기를 빼면 참조 하나의 크기가 나올 것 같은데, 압축을 했든 안 했든 셋 다 8바이트다.

길이가 백만인 배열에서 빈 배열 크기 16을 빼면 31g에서는 400만, 32g와 33g에서는 800만이 남는다. 백만으로 나눠 보니 여기서야 4바이트와 8바이트로 갈린다. 마지막에 같이 찍은 `byte[1_000_000]`은 각 칸에 1바이트짜리 값을 그대로 넣으니 셋 다 1,000,016바이트였다.

그림에서 24바이트 떨어진 곳을 3으로 표시할 수 있었던 건 객체가 8바이트 단위로 시작해서였다. 배열 바로 다음에 만들 객체도 마찬가지다. 31g에서 한 칸짜리 배열은 16에 4를 더하면 20이라 24까지 4바이트를 비워 둬야 한다. 33g에서는 참조가 8바이트라 그 자리를 다 쓴다. 백만 칸이면 400만 바이트가 8로 나누어떨어져서 남는 자리가 없다.

33g에서도 정렬 단위를 16바이트로 바꾸면 32비트로 가리킬 수 있는 범위가 두 배가 된다. 똑같은 네 배열을 이 옵션으로 다시 보면 아까까지 차이가 없던 두 번째 줄도 달라진다.

```sh
java -Xms64m -Xmx33g -XX:+UseG1GC \
  -XX:ObjectAlignmentInBytes=16 \
  -XX:+PrintFlagsFinal \
  -javaagent:slots.jar \
  Slots > aligned.log
grep UseCompressedOops aligned.log
tail -4 aligned.log
```

`UseCompressedOops`가 `true`로 바뀌었다.

```text
16
32
4000016
1000016
```

참조는 다시 4바이트가 됐다. 이번엔 20바이트 다음의 16바이트 경계가 32라서 한 칸짜리 배열에 빈 공간이 12바이트나 생긴다.

33g에서 `Object[1_000_000]` 하나만 보면 정렬을 바꿔서 400만 바이트를 아꼈다. 같은 백만 칸을 `Object[1]` 백만 개로 만들었다면 하나에 24바이트씩이던 게 32바이트씩이니 배열만 800만 바이트가 더 든다는 계산이 나온다.

---
title: "힙을 1기가 늘렸더니 빈칸 백만 개가 400만 바이트 더 먹는다"
description: "아무것도 안 넣은 Object 배열을 31g와 32g에서 쟀다. 33g에서도 참조를 4바이트로 줄일 수 있었는데, 그랬더니 이번엔 한 칸짜리 배열이 커졌다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - 메모리
  - Compressed Oops
---

[커플석 예제](/books/under-the-jvm/05-gc-roots/)에서 표를 다 취소해도 좌석 배열은 남았다. 그럼 빈자리만 백만 개 만들어 놓으면 얘는 얼마나 먹을까.

```java
new Object[1_000_000]
```

표는 한 장도 안 만들었다. 전부 `null`이다. macOS의 64비트 Temurin 25.0.4.1에서 G1을 쓰고 최대 힙만 바꿔 가며 이 배열의 크기를 쟀다. 단위는 바이트다.

| 최대 힙 | Object 백만 칸 | byte 백만 칸 |
| --- | ---: | ---: |
| 31g | 4,000,016 | 1,000,016 |
| 32g | 8,000,016 | 1,000,016 |
| 33g | 8,000,016 | 1,000,016 |

`byte[]`는 그대로다. 왼쪽도 끝에 붙은 16은 그대로고.

**400만을 백만으로 나누면 딱 4다.** 한 칸에 4바이트씩 더 든다. 도대체 `null`에 뭐가 들었다고..

## 빈칸에 내일은 표가 들어온다

오늘 비어 있어도 내일은 어느 표든 가리킬 수 있어야 한다. 자바 객체 배열은 칸마다 그 참조를 적을 자리를 미리 잡아 둔다. 반면 `byte[]`에는 그 자리에 값 자체가 들어간다.

64비트 주소를 그대로 적으면 8바이트다. 그런데 위 JVM에서 객체 시작 주소는 8바이트 간격으로 정렬돼 있다. 힙의 기준 주소에서 0, 8, 16, 24바이트 떨어진 곳은 객체가 시작할 수 있어도 17바이트 떨어진 곳은 어차피 못 쓴다.

그럼 24라고 쓸 필요가 있나? 세 칸 떨어졌다고 적어 뒀다가 읽을 때 8을 곱하면 되는데.

![기준 주소에서 24바이트 떨어진 객체를 8바이트 단위로 세면 세 칸이다. 참조에 적은 3에 8을 곱하고 기준 주소를 더한다.](./eight-byte-steps.svg)

[HotSpot의 압축 참조](https://docs.oracle.com/en/java/javase/25/vm/java-hotspot-virtual-machine-performance-enhancements.html)가 이 방법을 쓴다. oop는 ordinary object pointer, 자바 객체를 가리키는 포인터다. 32비트로 칸 번호를 적으면 참조 하나가 4바이트다. 0은 `null`에 쓰고, 나머지는 [칸 번호를 왼쪽으로 3비트 밀어 기준 주소에 더한다](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/compressedOops.inline.hpp). 그림은 이 계산만 보여 주는 예다.

`2³² × 8바이트 = 32 GiB`. 32라는 숫자가 여기서 나온다. 그러면 32g까지는 돼야 하는 거 아닌가?

[HotSpot이 최대 힙을 계산하는 코드](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/runtime/arguments.cpp#L1411-L1442)를 보면 이 범위를 힙에 다 주지 않는다. 힙 앞에 둘 널 페이지에 필요한 공간을 힙 정렬 조건에 맞춰 올림한 뒤 뺀다. 실제로 `-Xmx31g`에서는 `UseCompressedOops`가 켜졌고 32g와 33g에서는 꺼졌다. 31g와 32g 사이에서 정확히 어디까지 되는지는 이 세 번으로 알 수 없다. 32 GiB를 실제로 다 채울 때까지 기다릴 일도 없었다. 시작할 때 준 `-Xms`는 내내 64m였다.

## 저 16을 빼도 되는지부터

배열 크기는 자바 에이전트가 받는 [Instrumentation.getObjectSize](https://docs.oracle.com/en/java/javase/25/docs/api/java.instrument/java/lang/instrument/Instrumentation.html#getObjectSize(java.lang.Object))로 구했다. JVM이 추정한 객체 하나의 크기다. 표까지 채워 넣어도 표 객체들의 크기를 다 더해 주는 메서드는 아니다.

`Slots.java`에 아래 코드를 넣었다. 에이전트가 `main`보다 먼저 실행하는 `premain`에서 길이가 0인 배열과 1인 배열도 같이 쟀다.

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

`-Xmx31g` 자리를 32g, 33g로 바꿔 가며 실행한다. 각 JVM이 큰 주소 공간을 예약하니 여유가 있는 64비트 로컬 환경에서 한 번씩 실행한다.

```sh
java -Xms64m -Xmx31g -XX:+UseG1GC \
  -XX:+PrintFlagsFinal \
  -javaagent:slots.jar \
  Slots > sizes.log
grep ObjectAlignmentInBytes sizes.log
grep UseCompressedOops sizes.log
tail -4 sizes.log
```

31g에서 정렬 단위는 8, `UseCompressedOops`는 `true`였다. 맨 아래 네 줄은 이렇다.

```text
16
24
4000016
1000016
```

잠깐. 첫 줄에서 둘째 줄로 가면 딱 한 칸 늘었는데 8바이트나 늘었다. 한 칸에 4바이트라며?

빈 배열 16바이트에 참조 하나를 더하면 20이다. 다음 객체도 8바이트 경계에서 시작하려면 4바이트를 더 비워야 한다. 그래서 24다. 백만 칸은 400만 자체가 8로 나누어떨어진다. 한 칸 대신 백만 칸에서 차이를 보니 그제야 참조 하나 크기가 보인다.

## 8을 곱해서 모자라면 16을 곱하면 되잖아

33g에서 이번엔 정렬 단위만 16바이트로 바꿨다.

```sh
java -Xms64m -Xmx33g -XX:+UseG1GC \
  -XX:ObjectAlignmentInBytes=16 \
  -XX:+PrintFlagsFinal \
  -javaagent:slots.jar \
  Slots > aligned.log
grep UseCompressedOops aligned.log
tail -4 aligned.log
```

`UseCompressedOops`가 다시 `true`다.

```text
16
32
4000016
1000016
```

한 칸이 가리키는 간격을 두 배로 늘렸으니 33g에도 32비트 번호가 통한다. 덕분에 백만 칸짜리 배열에서 400만 바이트를 아꼈다. 그런데 두 번째 줄을 보자. 20바이트 다음의 16바이트 경계는 32다.

빈 좌석 백만 개를 배열 하나로 만들 거면 반갑다. 한 칸짜리 배열 백만 개로 만들어 뒀으면? 33g에 기본 정렬일 때 하나에 24바이트였으니, **정렬을 16바이트로 바꾸고 오히려 800만 바이트를 더 쓴다.** 배열들만 센 계산이다. 힙을 더 주면 표가 몇 장 더 들어가느냐는 질문에는 좌석을 어떻게 만들어 뒀는지부터 봐야겠다.

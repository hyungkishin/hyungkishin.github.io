---
title: "false sharing과 두 카운터 사이의 56바이트"
description: "a와 b 사이에 끼워 넣은 long 일곱 개를 빼고 @Contended를 붙였다. 얼마나 떨어졌나 찍어 봤더니 b가 a 바로 뒤에 있었다."
date: 2026-12-08
update: 2026-12-08
tags:
  - JVM
  - 하드웨어
  - 동시성
---

캐시 라인이 64바이트면 패딩을 56바이트만 줘도 될 텐데, `@Contended`는 왜 128바이트씩이나 줄까?

```java
class Counters {
    volatile long a;
    // 56바이트를 띄우려는 의도
    long p1, p2, p3, p4, p5, p6, p7;
    volatile long b;
}
```

`p1`부터 `p7`까지는 갖다 쓸 데가 없다. `a` 하나에 8바이트, `p1`부터 `p7`까지가 56바이트. 써 놓은 순서대로만 들어가면 `a`에서 딱 64바이트 가서 `b`가 시작한다. 카운터 두 개 쓰겠다고 `long`을 아홉 개나 선언한 이유다.

스레드 하나는 `a++`만 하고 다른 하나는 `b++`만 한다고 치자. 중간에 일곱 개를 다 빼 버려도 두 스레드가 끝나고 찍어 보면 값은 똑같을 거다. ( `volatile`을 붙여서 `++`가 한 번에 된다는 얘기는 아니다. `a`를 올리는 스레드가 하나밖에 없고 `b`도 마찬가지다. )

일곱 개를 뺐더니 `a`하고 `b`가 한 캐시 라인에 들어갔다고 하자. 코어 2에서 `b`를 읽어 L1 캐시에 가져올 때 `a`도 같이 온다. 코어 1에서 `a`를 고치면 이제 코어 2에 있는 `a`는 예전 값이다. 어차피 여기서 쓸 건 `b`밖에 없는데 `b`는 그대로 써도 되지 않나?

『Optimizing Cloud Native Java』 7장에 나오는 MESI에서 Modified, Exclusive, Shared, Invalid를 매기는 단위가 저 한 줄이다. 둘이 읽기만 하면 Shared로 갖고 있어도 되는데 한쪽에서 쓰려면 다른 쪽 사본을 통째로 무효화한다. `b`까지 Invalid다.

![두 코어가 a와 b를 번갈아 쓸 때 같은 캐시 라인의 사본은 M과 I를 오간다. 둘을 갈라 놓으면 각자 자기 라인에 쓴다.](./line-ping-pong.svg)

이제 코어 2에서 `b`를 하나 올리려면 아까 고친 `a`까지 다시 가져와야 한다. 기껏 받아 와서 `b`를 고치고 나면 이번엔 코어 1에서 똑같은 짓을 해야 하고. 이렇게 서로 다른 값을 쓰면서 한 라인을 주고받는 게 false sharing이다. 둘 다 `a`를 올리는 거라면 진짜로 공유하는 거라(true sharing) `b`를 아무리 멀리 갖다 놔도 소용없다.

## 56바이트를 띄웠다는 건 내 계산이고

```bash
# Linux
cat /sys/devices/system/cpu/cpu0/cache/index0/coherency_line_size
getconf LEVEL1_DCACHE_LINESIZE

# macOS
sysctl hw.cachelinesize
```

맥에서 `hw.cachelinesize`를 찍으니 128이 나왔다. `a`가 라인 맨 앞에 있으면 `b`는 딱 한가운데다. `a`가 뒤쪽 절반에서 시작하면 둘이 갈라지고. 주소 차이가 64바이트로 같아도 그렇다.

거기다 [JVM 명세 2.7절](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-2.html#jvms-2.7)에는 객체 안을 어떻게 배치할지 정해 놓지 않았다. 내가 쓴 순서대로 들어갔는지부터 JOL 같은 걸로 필드 위치를 봐야 안다.

```java
import jdk.internal.vm.annotation.Contended;

class Counters {
    volatile long a;
    @Contended volatile long b;
}
```

그래서 `Counters`를 이렇게 바꿨다. `b`를 따로 떼어 놓는 건 JVM에 맡기고. `jdk.internal`로 시작하는 패키지라 컴파일할 때부터 `--add-exports`로 열어 줘야 한다.

```sh
pkg=java.base/jdk.internal.vm.annotation
javac --add-exports \
  "$pkg=ALL-UNNAMED" Counters.java
```

객체 시작부터 두 필드까지 몇 바이트인지도 찍어 봤다. 위치를 알아내려고 갖다 쓴 `Unsafe`도 JDK 내부 클래스라 이번엔 `jdk.internal.misc`까지 열었다.

```java
import jdk.internal.misc.Unsafe;

class Offset {
  public static void main(
      String[] args) {
    var u = Unsafe.getUnsafe();
    for (var name : args) {
      var offset = u.objectFieldOffset(
          Counters.class, name);
      System.out.println(
          name + " " + offset);
    }
  }
}
```

```sh
open=java.base/jdk.internal.misc=ALL-UNNAMED
javac --add-exports "$open" Offset.java
java --add-exports "$open" Offset a b
```

macOS의 Temurin 25.0.4.1에서 `a`가 16, `b`가 24였다.

16 다음에 24면 `a` 끝나자마자 `b`다. 패딩이 한 바이트도 안 들어갔다.

```bash
java -XX:+PrintFlagsFinal -version | grep -E "RestrictContended|ContendedPaddingWidth|EnableContended"
```

| 플래그 | 기본값 | 뜻 |
| --- | --- | --- |
| `EnableContended` | `true` | `@Contended` 지원을 켠다 |
| `RestrictContended` | `true` | `@Contended`를 신뢰하는 클래스(JDK 내부)에만 허용한다 |
| `ContendedPaddingWidth` | `128` | `@Contended` 필드에 넣을 패딩 바이트 수 |

`EnableContended`도 `true`고 `RestrictContended`도 `true`다. JDK 안에서나 쓰게 해 둔 걸 갖다가 내 클래스에 붙였다. 컴파일할 때 패키지 열어 준 걸로는 이 제한이 안 풀린다.

```sh
java --add-exports "$open" \
  -XX:-RestrictContended Offset a b
```

다시 컴파일할 것도 없이 실행할 때 제한을 풀어 주니까 `a`는 그대로 16이고 `b`가 152로 갔다. 152에서 16을 빼면 136. 여기서도 `a`가 먹은 8바이트를 빼야 [HotSpot에 적힌 128](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/hotspot/share/runtime/globals.hpp#L805-L812)이 나온다.

이 맥의 라인 크기하고 마침 같았다. 64바이트짜리 라인을 쓰는 CPU에서도 옆 라인까지 미리 읽어 오는 프리페치 때문에 두 줄을 띄운다는 얘기가 있는데, JDK에서 128로 정한 이유가 그건지는 찾지 못했다.

## LongAdder에서 패딩을 넣은 곳

```java
@jdk.internal.vm.annotation.Contended static final class Cell {
    volatile long value;
    ...
}
```

[Striped64 소스](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/share/classes/java/util/concurrent/atomic/Striped64.java#L63-L72)에선 `@Contended`가 `value` 한 줄 위, `Cell` 클래스에 붙어 있다. `javap -v 'java.util.concurrent.atomic.Striped64$Cell'`로 열어도 `RuntimeVisibleAnnotations`에 저게 나온다.

통계를 낸다고 여러 스레드가 `AtomicLong` 하나에다 더하면 다들 같은 값을 고친다. `LongAdder`는 이렇게 한 군데서 경합이 생기면 여러 `Cell`에 나눠 더했다가 `sum()` 할 때 합친다. 기껏 나눠 놨는데 두 `Cell`이 나란히 붙어 버리면 아까 `a`하고 `b`가 된다. 주석에 배열 얘기가 나오는 게 이 때문이다.

다 더하고 나서 합계를 볼 거면 이걸 쓰겠다. 번호표를 뽑겠다고 `increment()` 하고 `sum()`을 부르면 그사이 남도 더할 수 있다. 더군다나 [합계를 내는 도중에 더한 값은 빠질 수도 있다](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/atomic/LongAdder.html#sum()). 번호표 두 장에 같은 번호가 찍혀도 이상할 게 없다.

큐에서 한쪽은 `head`를 옮기고 한쪽은 `tail`을 옮기는 거라면 둘을 합칠 일부터가 없다. 여기선 두 필드에 쓰기가 몰릴 때 간격을 벌려 볼 만하다. 다만 `Counters`를 백만 개 만들면 안 쓰는 그 128바이트도 백만 번 들어간다.

## a가 1억이면 1억 번 썼을까

맨 위 코드로 돌아가서 패딩을 넣기 전후로 `a++`하고 `b++`를 1억 번씩 시켜 보려면 `volatile`은 양쪽 다 놔둬야겠다. 그거까지 빼고 따로 동기화도 안 하면 중간에 `a`가 얼마였는지 다른 스레드가 본다는 보장이 없다. JIT이 레지스터에서 실컷 더하고 마지막에 한 번 써 버려도 끝에 가서 찍은 값은 1억이다. 더하는 동안엔 두 코어가 서로 라인을 뺏어 올 일도 없고.

`AtomicLongArray.set`으로 두 칸에 매번 써도 된다. 어느 쪽이든 스레드를 띄우고 처음 컴파일하는 시간을 따로 떼려고 JMH에서 워밍업하고 재는 구간을 나누겠다. HotSpot 기본 정렬은 8바이트라 JVM을 새로 띄울 때마다 두 값 사이로 라인 경계가 지나갈 수도 있다. 여러 번 띄워 보거나, 이 맥이라면 `-XX:ObjectAlignmentInBytes=128`로 객체 시작을 라인에 맞춰 놓고 비교할 수 있다. 이 옵션은 다른 객체의 정렬까지 다 바꾼다.

여기서 재 본 건 `b`가 얼마나 밀렸느냐까지다. 24에서 152로 갔으니 두 필드가 갈라진 건 알겠다. 원래 16하고 24일 때 둘이 같은 라인에 있었는지는 객체가 어디서 시작했는지까지 알아야 한다.

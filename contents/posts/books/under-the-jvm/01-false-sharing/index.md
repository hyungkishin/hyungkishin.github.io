---
title: "false sharing은 왜 생기고 어떻게 막을까"
description: "내 노트에는 '같은 64B 캐시 라인'이라고 적혀 있는데, JVM이 @Contended 필드에 넣는 패딩 기본값은 128바이트다. 서로 다른 변수를 쓰는 두 스레드가 왜 서로를 느리게 만드는지, 막는 방법마다 무엇을 치러야 하는지 책과 JDK 소스로 따라간 노트."
date: 2026-12-08
update: 2026-12-08
tags:
  - JVM
  - 하드웨어
  - 동시성
---

내 노트에는 이렇게 적혀 있다.

```text
false sharing: 같은 64B 캐시 라인의 다른 변수를 서로 다른 코어가 씀 → MESI 무효화 핑퐁. 패딩/@Contended.
```

그런데 JVM의 `ContendedPaddingWidth` 기본값은 128이다. `@Contended`를 붙인 필드 앞뒤로 128바이트를 띄운다는 뜻이다. 라인이 64바이트라면 왜 두 배를 띄울까? 이 숫자 하나를 붙잡고 노트의 한 줄을 처음부터 다시 풀었다.

## 공유한 적 없는 변수가 왜 부딪칠까

CPU 캐시는 바이트 하나씩 가져오지 않는다. 메모리를 cache line이라는 고정 크기 덩어리로 옮기고, 코어마다 가진 L1에 그 덩어리 단위로 사본을 둔다. 『Optimizing Cloud Native Java』 7장이 설명하는 MESI 프로토콜도 라인 단위로 상태를 매긴다. Modified, Exclusive, Shared, Invalid 넷 중 하나다.

여러 코어가 같은 라인을 읽기만 하면 모두 Shared로 사본을 나눠 갖는다. 문제는 쓰기다. 한 코어가 라인에 쓰려면 그 라인을 Modified로 만들어야 하고, 그러려면 다른 코어의 사본을 Invalid로 바꿔야 한다. 다른 코어가 다시 그 라인을 쓰려면 사본을 새로 받아 와야 한다.

여기서 변수 `a`와 `b`가 같은 라인에 있다고 하자. 스레드 하나는 `a`만, 다른 스레드는 `b`만 쓴다. 코드로 보면 둘은 아무것도 공유하지 않는다. 락도 필요 없다. 그런데 하드웨어가 보는 단위는 변수가 아니라 라인이라서, 코어 1이 `a`를 쓸 때마다 코어 2의 사본이 무효가 되고, 코어 2가 `b`를 쓸 때마다 코어 1의 사본이 무효가 된다. 라인이 두 코어 사이를 계속 오간다.

![왼쪽은 a와 b가 같은 cache line에 있어서 코어 1과 코어 2가 쓸 때마다 상대 사본을 Invalid로 만들고 라인을 다시 가져온다. 오른쪽은 패딩으로 a와 b를 다른 라인에 두어 두 코어가 각자 자기 라인을 Modified로 쥐고 쓴다.](./line-ping-pong.svg)

"false"가 붙은 이유가 이것이다. 공유가 없는데 공유한 것처럼 비용을 낸다. 실제로 같은 변수를 여러 스레드가 쓰는 건 true sharing이고, 그건 코드가 정말로 공유하니 설계를 바꿔야 할 문제다.

## 라인은 몇 바이트일까

노트의 64는 내가 어디선가 보고 적은 숫자다. 라인 크기는 CPU마다 정해져 있으니, 글을 읽는 사람이 쓰는 기계에서 물어보는 편이 정확하다.

```bash
# Linux
cat /sys/devices/system/cpu/cpu0/cache/index0/coherency_line_size
getconf LEVEL1_DCACHE_LINESIZE

# macOS
sysctl hw.cachelinesize
```

어느 쪽이든 바이트 단위 숫자 하나가 나온다. 모든 기계에서 이 값이 64라는 보장은 없으니, 노트에 "64B"를 못 박아 둔 게 걸렸다. 정확히 쓰면 "같은 cache line"까지이고, 몇 바이트인지는 기계에 물어볼 일이다.

그럼 JVM은 왜 128일까. 128이 64의 두 배라서 인접한 라인을 같이 가져오는 하드웨어 프리페치까지 피하려는 값이라는 설명을 본 적은 있다. 다만 그 근거를 OpenJDK 소스나 문서에서 찾지는 못했다. JVM 기본값은 어느 CPU에서 돌지 모른 채 정해야 하니 넉넉하게 잡았으리라는 짐작까지만 남겨 둔다.

## 막는 방법은 결국 떼어 놓기다

쓰기가 몰리는 변수끼리 다른 라인에 있게 만들면 된다. 방법은 세 가지가 있고, 치르는 비용이 다르다.

### 손으로 패딩 필드를 넣는다

가장 먼저 떠오르는 건 사이에 쓰지 않는 필드를 채워 넣는 방법이다.

```java
class Counters {
    volatile long a;
    long p1, p2, p3, p4, p5, p6, p7;   // 56바이트를 띄우려는 의도
    volatile long b;
}
```

의도는 분명한데 보장이 없다. JVM 명세 2.7절은 객체의 내부 구조를 정하지 않는다고 적는다. 필드를 선언한 순서대로 메모리에 놓는다는 약속이 없다는 뜻이다. 패딩 필드를 넣었다면 실제 오프셋을 꼭 봐야 한다. `Unsafe.objectFieldOffset`이나 JOL 같은 도구로 `a`와 `b`의 오프셋 차이가 라인 크기 이상인지 확인한다.

### @Contended를 붙인다

JDK에는 이 일을 JVM이 대신 하게 하는 애노테이션이 있다.

```java
import jdk.internal.vm.annotation.Contended;

class Counters {
    volatile long a;
    @Contended volatile long b;
}
```

패키지 이름에 `internal`이 들어 있다. `java.base` 모듈이 이 패키지를 밖으로 공개하지 않아서, 그냥 `javac`로 컴파일하면 패키지가 보이지 않는다는 오류가 난다. 컴파일할 때 `--add-exports java.base/jdk.internal.vm.annotation=ALL-UNNAMED`가 필요하다.

컴파일이 돼도 끝이 아니다. 실행할 때 걸리는 플래그가 하나 더 있다. JDK 25의 기본값은 이렇다.

| 플래그 | 기본값 | 뜻 |
| --- | --- | --- |
| `EnableContended` | `true` | `@Contended` 지원을 켠다 |
| `RestrictContended` | `true` | `@Contended`를 신뢰하는 클래스(JDK 내부)에만 허용한다 |
| `ContendedPaddingWidth` | `128` | `@Contended` 필드에 넣을 패딩 바이트 수 |

`RestrictContended`가 기본으로 켜져 있으니, 내 클래스에 붙인 `@Contended`는 실행 옵션에 `-XX:-RestrictContended`를 주지 않으면 무시된다. 경고가 나오는지는 확인하지 못했다. 그러니 붙였다고 안심하지 말고 필드 오프셋을 본다. 제한이 풀려 있으면 `b`의 오프셋이 `a` 바로 뒤가 아니라 그보다 `ContendedPaddingWidth`만큼 뒤에 있어야 한다.

플래그 값은 아래 명령으로 지금 쓰는 JDK에서 볼 수 있다.

```bash
java -XX:+PrintFlagsFinal -version | grep -E "RestrictContended|ContendedPaddingWidth|EnableContended"
```

### 이미 떼어 놓은 JDK 클래스를 쓴다

JDK 안에서는 `@Contended`가 실제로 쓰인다. 대표가 `LongAdder`다. `LongAdder`는 값을 하나의 필드가 아니라 셀 여러 개에 나눠 쌓고, 스레드마다 다른 셀에 더하게 한다. 그 셀 클래스가 `Striped64.Cell`이다. JDK 25 소스에서 선언은 이렇다.

```java
@jdk.internal.vm.annotation.Contended static final class Cell {
    volatile long value;
    ...
}
```

소스의 주석은 셀을 "a variant of AtomicLong padded (via @Contended) to reduce cache contention"이라고 부른다. 배열에 담긴 원자 객체들은 메모리에 나란히 놓이기 쉬워서 라인을 같이 쓰게 되고, 그래서 패딩을 넣었다는 설명이 이어진다. 내가 손으로 하려던 일을 JDK가 이미 해 둔 셈이다. 게다가 JDK 클래스라서 `RestrictContended` 제한에 걸리지 않는다.

`javap -v 'java.util.concurrent.atomic.Striped64$Cell'`로 클래스 파일을 열면 `RuntimeVisibleAnnotations` 아래에 `jdk.internal.vm.annotation.Contended`가 보여야 한다.

## 효과를 재려면 무엇을 조심할까

false sharing은 코드만 봐서는 드러나지 않으니 결국 측정으로 판단해야 한다. 그런데 순진하게 짠 벤치마크는 차이를 지우기 쉽다. 내가 읽으면서 걸린 함정은 셋이다.

먼저 쓰기가 실제로 메모리까지 가야 한다. 일반 필드에 `a++`를 1억 번 하는 루프라면, JIT은 다른 스레드가 그 값을 보는지 신경 쓸 의무가 없다. 자바 메모리 모델이 `volatile`이 아닌 필드에는 그런 가시성을 약속하지 않기 때문이다. 그러면 값을 레지스터에 쥐고 돌다가 한꺼번에 쓰는 식으로 바꿀 수 있고, 라인을 주고받을 일 자체가 사라진다. `volatile` 필드나 `AtomicLongArray.set`처럼 매번 써야 하는 연산으로 재야 한다.

다음은 시작 주소다. HotSpot은 객체를 기본적으로 8바이트 경계에 놓는다(`ObjectAlignmentInBytes` 기본값 8). 두 변수 사이 간격은 내가 정해도, 라인 경계가 그 사이 어디에 떨어지는지는 객체가 어디에 놓였느냐에 달렸다. 같은 간격이 어떤 실행에서는 같은 라인, 어떤 실행에서는 다른 라인이 될 수 있다는 뜻이다. JVM을 여러 번 띄워 분포를 보거나, `-XX:ObjectAlignmentInBytes=128`처럼 정렬을 라인 크기 이상으로 올려 시작점을 고정한다.

마지막은 워밍업이다. 짧은 루프는 스레드를 만들고 인터프리터로 돌다가 컴파일하는 시간에 묻힌다. JMH를 쓰면 워밍업 반복과 측정 반복을 나눠 준다. JMH 없이 재야 한다면 한 JVM 안에서 같은 측정을 여러 회차 돌려 뒤쪽 회차만 본다.

## 운영에서는 언제 신경 써야 할까

대부분의 서비스 코드에서는 신경 쓰지 않아도 된다. false sharing의 비용은 쓰기 한 번마다 라인을 받아 오는 시간이라서, 같은 라인에 다른 코어의 쓰기가 아주 촘촘하게 몰려야 눈에 띈다. 요청 하나 처리하면서 필드를 몇 번 바꾸는 코드라면 요청 처리의 다른 비용에 묻힌다. 한 스레드만 쓰는 필드나 읽기만 많은 필드는 애초에 해당하지 않는다. 읽기는 여러 코어가 Shared로 나눠 가질 수 있어서다.

신경 쓸 자리는 여러 스레드가 서로 다른 변수를 쉬지 않고 쓰는 곳이다. 스레드마다 따로 올리는 통계 카운터, 생산자와 소비자가 각자 움직이는 큐의 head와 tail 인덱스 같은 것들이다. 이런 자리에서 프로파일러가 특정 필드 쓰기에 시간이 몰린다고 보여 주면 의심해 볼 만하다.

막는 방법을 고를 때는 순서가 있다. 카운터라면 `AtomicLong` 대신 `LongAdder`를 먼저 본다. JDK가 이미 패딩을 넣었고, 따로 플래그를 챙길 일이 없다. 직접 `@Contended`를 쓰기로 했다면 비용 두 가지를 같이 떠안는다. 하나는 운영 설정이다. `--add-exports`와 `-XX:-RestrictContended`가 빌드와 실행 옵션에 남아야 하고, 누가 이 옵션을 빼면 애노테이션은 조용히 효력을 잃는다. 다른 하나는 메모리다. 필드 하나에 128바이트씩 객체가 커지니, 인스턴스가 수백만 개인 클래스에 붙이면 그만큼 힙이 늘어난다. 인스턴스가 몇 개뿐인 공유 카운터에만 붙이는 게 맞다.

어느 쪽이든 효과는 자기 장비에서 확인한다. 몇 배 느려지는지는 CPU 종류와 두 스레드가 어느 코어에 올라갔는지에 따라 달라서, 다른 사람의 숫자를 옮겨 올 수 없다.

`ContendedPaddingWidth`가 왜 128인지는 소스에서 근거를 찾지 못한 채로 남았다.

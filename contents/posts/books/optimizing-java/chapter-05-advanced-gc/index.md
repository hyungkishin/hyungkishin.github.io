---
title: "5장. GC 멈춤을 줄이면 무엇을 내줄까"
description: "배치 작업은 GC가 수십 초 멈춰도 괜찮을 수 있다. 애플리케이션과 동시에 마킹하려면 쓰기 장벽이 필요한 이유를 tri-color marking으로 따라가고, G1 region 크기를 책과 OpenJDK 25 소스로 맞춰 봤더니 둘이 달랐다."
date: 2026-11-16
update: 2026-12-08
tags:
  - 독서
  - JVM
  - GC
---

GC가 수십 초 멈춰도 아무 문제가 없는 애플리케이션이 있다. 『Optimizing Cloud Native Java』 5장이 드는 예는 병렬 배치 작업이다. 정해진 시간 안에만 끝나면 멈춤이 길든 짧든 상관없다. 이런 작업에는 CPU를 덜 쓰고 처리량이 높은 수집기가 낫다.

그럼 짧은 멈춤을 얻으려고 내주는 건 무엇일까?

## 멈추지 않고 표시하려면

G1, Shenandoah, ZGC 같은 동시 수집기는 애플리케이션이 도는 동안 GC 일을 나눠 한다. 마킹도 애플리케이션과 같이 돌린다.

기본 알고리즘은 tri-color marking이다. GC 루트를 회색으로, 나머지를 흰색으로 칠한다. 회색 객체를 하나 골라 흰색 자식이 있으면 그 자식을 회색으로, 없으면 자기를 검은색으로 칠한다. 회색이 남지 않으면 끝이고, 흰색으로 남은 게 쓰레기다.

그런데 마킹하는 동안 애플리케이션도 참조를 바꾼다.

![루트 R에서 A와 B를 거쳐 C로 가는 그래프를 마킹한다. A가 이미 검은색이 된 뒤에 애플리케이션이 A에서 C를 가리키게 하고, B에서 C로 가던 참조는 지운다. 마킹이 끝나면 C는 흰색으로 남아 수거 대상이 되지만, 검은색 A가 여전히 C를 가리킨다. 쓰기 장벽이 A.f = C를 쓰는 순간 C를 회색으로 칠하면 C도 검은색이 되어 살아남는다.](./tri-color-barrier.svg)

검은색이 된 객체는 다시 보지 않는다. 그래서 검은 A가 새로 가리킨 C는, B에서 오던 길마저 끊기면 아무도 찾지 못한다. 살아 있는 C를 수거해 버린다.

이걸 막으려면 `A.f = C`를 쓰는 순간 GC가 끼어들어 C를 회색으로 칠해야 한다. 참조를 쓸 때마다 붙는 이 코드를 쓰기 장벽이라고 한다.

그러면 참조를 쓸 때마다 장벽 코드가 한 번 더 돈다. ZGC처럼 참조를 읽을 때 장벽(load barrier)을 두는 수집기도 있다. GC 스레드도 애플리케이션과 같은 코어를 나눠 쓴다([키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 5-01).

## G1의 region 크기

G1은 힙을 같은 크기의 region으로 나눈다. Eden, Survivor, Old도 region 묶음이라 힙 여기저기 흩어져 있어도 된다. 그래서 쓰레기가 많은 region만 골라 수집할 수 있다.

region 크기를 정하는 방법은 책과 소스가 달랐다.

책에는 힙 크기를 2,048로 나누고, 허용되는 크기(1MB부터 2의 거듭제곱) 가운데 가까운 아래 값으로 내린다고 나온다. OpenJDK 25의 `g1HeapRegion.cpp`는 이렇다.

```cpp
region_size = clamp(max_heap_size / G1HeapRegionBounds::target_number(),
                    G1HeapRegionBounds::min_size(),
                    G1HeapRegionBounds::max_ergonomics_size());

// Make sure region size is a power of 2. Rounding up since this
// is beneficial in most cases.
region_size = round_up_power_of_2(region_size);
```

`target_number()`는 2,048이고, 자동으로 고를 때 상한은 32MB, 최솟값은 1MB다. 마지막 줄이 내림이 아니라 올림이다.

최대 힙이 12GB라면 12GB ÷ 2,048 = 6MB다. 책의 방식이면 4MB, 소스의 방식이면 8MB가 된다.

## 확인하는 법

JVM이 실제로 고른 값은 시작 로그에서 볼 수 있다.

```sh
java -Xmx12g -Xlog:gc+init -version
```

출력 가운데 `Heap Region Size:` 줄을 본다. 소스대로라면 `8M`이 나와야 한다.

## 처음 틀리게 이해했던 것

Oracle JDK와 OpenJDK의 차이를 묻는 질문에 제대로 답하지 못했다. 둘은 같은 소스에서 나오고 라이선스와 지원이 다르다는 게 기본 답이다.

5장 각주에 구체적인 차이가 하나 있었다. Oracle은 Shenandoah를 빌드에 넣지 않고, 다른 OpenJDK 빌드에는 들어 있다. 같은 `-XX:+UseShenandoahGC`가 어떤 JDK에서는 되고 어떤 JDK에서는 안 된다(3-15).

5장 키워드는 키워드 학습 2편의 5-01부터 5-17까지에 모아 두었다. G1의 SATB는 5-04, Shenandoah와 ZGC가 객체를 옮기는 방법은 5-11과 5-13에 있다.

## 아직 모르는 것

region 크기를 왜 올림으로 바꿨는지 소스 주석에는 "대부분의 경우 이득"이라고만 적혀 있다. 이 변경이 들어간 JDK 버전과 이슈는 아직 찾지 못했고, 책의 설명이 어느 버전 기준인지도 모른다.

장벽 비용이 실제로 얼마인지도 모른다. 쓰기 장벽과 load barrier가 JIT이 만든 기계어에 명령 몇 개로 들어가는지는 6장의 컴파일 로그를 읽을 수 있게 된 뒤에 보려고 한다.

## 참고자료

- 『Optimizing Cloud Native Java』 5장, 「Tradeoffs and Pluggable Collectors」, 「JVM Safepoints」, 「Tri-Color Marking」, 「Forwarding Pointers」, 「G1 Heap Layout and Regions」, 「Remembered Sets」, 「JVM Config Flags for G1」, 「Shenandoah」, 「ZGC」
- [OpenJDK 25 g1HeapRegion.cpp의 setup_heap_region_size](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1HeapRegion.cpp)
- [OpenJDK 25 g1HeapRegionBounds.hpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1HeapRegionBounds.hpp)
- Edsger Dijkstra 외, 「On-the-Fly Garbage Collection: An Exercise in Cooperation」, Communications of the ACM 21, 1978
- [JEP 158: Unified JVM Logging](https://openjdk.org/jeps/158)

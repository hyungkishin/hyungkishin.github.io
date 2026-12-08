---
title: "5장. GC 멈춤을 줄이면 무엇을 내줄까"
description: "보고 있던 서비스의 운영 설정에 -XX:+UseSerialGC가 적혀 있었다. 멈춤을 줄이는 수집기는 무엇을 내주는지, Oracle JDK에는 왜 Shenandoah가 없는지 5장에서 읽었다."
date: 2026-11-16
update: 2026-12-08
tags:
  - 독서
  - JVM
  - GC
---

5장을 시작하면서 같이 본 건 어느 서비스의 운영 설정이었다. 컨테이너 메모리 한도 1400m에 `-XX:MaxRAMPercentage=70`, 그리고 `-XX:+UseSerialGC`.

Serial이면 GC 동안 애플리케이션이 전부 멈춘다. 5장 첫 절이 이 선택 얘기다. 병렬 배치처럼 정해진 시간 안에만 끝나면 되는 작업은 GC가 수십 초 멈춰도 괜찮고, 그럴 땐 CPU를 덜 쓰고 처리량이 높은 수집기가 낫다.

G1, Shenandoah, ZGC처럼 애플리케이션이 도는 동안 마킹을 같이 하는 수집기는 멈춤을 줄이는 대신 뭔가를 내준다. 마킹하는 도중에도 애플리케이션이 참조를 바꾸기 때문이다.

![루트 R에서 A와 B를 거쳐 C로 가는 그래프를 마킹한다. A가 이미 검은색이 된 뒤에 애플리케이션이 A에서 C를 가리키게 하고, B에서 C로 가던 참조는 지운다. 마킹이 끝나면 C는 흰색으로 남아 수거 대상이 되지만, 검은색 A가 여전히 C를 가리킨다. 쓰기 장벽이 A.f = C를 쓰는 순간 C를 회색으로 칠하면 C도 검은색이 되어 살아남는다.](./tri-color-barrier.svg)

이미 검은색이 된 A가 흰 C를 새로 가리키고, B에서 C로 가던 참조가 끊기면 C는 살아 있는데 수거된다. 그래서 `A.f = C`를 쓰는 순간 C를 회색으로 칠하는 쓰기 장벽이 붙는다. 참조를 쓸 때마다(ZGC는 읽을 때도) 이 코드가 돌고, GC 스레드는 애플리케이션과 코어를 나눠 쓴다.

Shenandoah 얘기가 나온 김에 하나 더. Oracle JDK와 OpenJDK가 뭐가 다르냐는 질문에 제대로 답을 못 했었다. 같은 소스에서 나오고 라이선스와 지원이 다르다. 5장 각주에 구체적인 차이가 있었는데, Oracle은 Shenandoah를 빌드에 넣지 않는다. 그러니 Oracle JDK에서는 `-XX:+UseShenandoahGC`를 쓸 수 없다.

G1이 쓰는 장벽 방식(SATB)은 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 5-04.

## 참고자료

- 『Optimizing Cloud Native Java』 5장, 「Tradeoffs and Pluggable Collectors」, 「JVM Safepoints」, 「Tri-Color Marking」, 「Forwarding Pointers」, 「G1 Heap Layout and Regions」, 「Remembered Sets」, 「JVM Config Flags for G1」, 「Shenandoah」, 「ZGC」
- [OpenJDK 25 g1HeapRegion.cpp의 setup_heap_region_size](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1HeapRegion.cpp)
- [OpenJDK 25 g1HeapRegionBounds.hpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1HeapRegionBounds.hpp)
- Edsger Dijkstra 외, 「On-the-Fly Garbage Collection: An Exercise in Cooperation」, Communications of the ACM 21, 1978
- [JEP 158: Unified JVM Logging](https://openjdk.org/jeps/158)

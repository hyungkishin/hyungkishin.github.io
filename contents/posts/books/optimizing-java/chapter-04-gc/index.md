---
title: "4장. GC는 어떤 객체를 Old로 보낼까"
description: "Old로 가는 기준을 두 번 연속 '많이 읽힌 것'이라고 답했다. 헤더에 쌓이는 건 읽힌 횟수가 아니라 GC를 버틴 횟수였다."
date: 2026-11-15
update: 2026-12-08
tags:
  - 독서
  - JVM
  - GC
---

Old로 가는 객체는 뭘로 정해질까. 나는 "많이 읽힌 것"이라고 답했고, 다시 물었을 때도 똑같이 답했다.

자주 쓰는 캐시가 Old에 있으니까, 자주 읽혀서 그쪽으로 옮겨졌겠지 싶었다.

HotSpot 객체 헤더의 첫 워드인 mark word에 age라는 값이 있다. Young GC에서 한 번 살아남을 때마다 1씩 오른다. 몇 번 읽혔는지는 어디서도 세지 않는다.

![요청마다 만든 DTO는 Young GC가 올 때 이미 죽어 있어 Eden과 함께 사라진다. 캐시에 넣은 객체는 GC를 한 번 버틸 때마다 헤더의 age가 1씩 올라 Survivor 두 칸을 오가고, age 15를 넘기면 Old로 옮겨진다. 살아남은 양이 Survivor에 다 들어가지 못하면 age와 상관없이 바로 Old로 간다.](./promotion-age.svg)

캐시가 Old에 있는 건 오래 살아서였다. 요청 DTO는 아무리 많이 읽혀도 요청이 끝나면 죽으니 Young에서 끝난다. ( DTO가 어디서 죽냐는 문제는 맞혔었다. 같은 얘기인데.. )

그럼 Spring 빈은? 이건 내가 물어봤다. 싱글톤 빈은 애플리케이션 컨텍스트가 붙들고 있는 동안 계속 살아 있으니, GC를 버틸 때마다 age가 올라 결국 Old로 간다. age는 4비트라 최댓값이 15고, `MaxTenuringThreshold` 기본값도 15다.

## 오래 안 살았는데 Old로 가는 경우

할당이 갑자기 몰리면 살아남은 양이 Survivor에 다 안 들어간다. 그러면 age와 상관없이 바로 Old로 간다. 곧 죽을 객체인데도 Full GC가 올 때까지 거기 남는다. 조기 승격이고, 이건 맞혔다.

못 답한 건 그다음 질문이었다. Old에서 Young을 가리키는 참조는 Old를 다 훑지 않고 어떻게 찾나? 카드 테이블을 쓴다는데, 그때는 이름도 몰랐다.

GC 문제는 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 4장 문항에.

## 참고자료

- 『Optimizing Cloud Native Java』 4장, 「Introducing Mark and Sweep」, 「Representing Objects at Runtime」, 「Weak Generational Hypothesis」, 「The “Classic” HotSpot Heap」, 「The Role of Allocation」
- [OpenJDK 25 markWord.hpp의 age 비트](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/markWord.hpp)
- [OpenJDK 25 ageTable.cpp의 임계값 계산과 로그 출력](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/ageTable.cpp)
- [OpenJDK 25 defNewGeneration.cpp의 desired survivor size](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/serial/defNewGeneration.cpp)
- [OpenJDK 25 gc_globals.hpp의 MaxTenuringThreshold, TargetSurvivorRatio, SurvivorRatio](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gc_globals.hpp)
- [JEP 519: Compact Object Headers](https://openjdk.org/jeps/519)

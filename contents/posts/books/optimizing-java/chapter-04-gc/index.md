---
title: "4장. GC는 어떤 객체를 Old로 보낼까"
description: "Old로 가는 기준을 묻는 질문에 두 번 연속 '많이 읽힌 것'이라고 답했다. 헤더에 남는 건 읽힌 횟수가 아니라 GC를 버틴 횟수였고, 할당이 빨라지면 곧 죽을 객체도 Old로 밀려 간다."
date: 2026-11-15
update: 2026-12-08
tags:
  - 독서
  - JVM
  - GC
---

Old로 가는 객체는 무엇으로 정해질까? 이 질문에 나는 두 번 연속 "많이 읽힌 것"이라고 답했다.

자주 쓰는 캐시가 Old에 있으니, 자주 읽혀서 그쪽으로 옮겨졌다고 생각했다. 『Optimizing Cloud Native Java』 4장을 읽고 나서야 GC가 그런 걸 세지 않는다는 걸 알았다.

## 헤더에 남는 건 GC를 버틴 횟수

HotSpot의 객체는 두 워드짜리 헤더로 시작한다. 그 첫 워드인 mark word에 age라는 값이 있다. 객체가 Young GC에서 한 번 살아남을 때마다 1씩 오른다.

살아남은 객체는 Survivor 두 칸을 오가고, age가 일정 값을 넘으면 Old(tenured)로 간다.

![요청마다 만든 DTO는 Young GC가 올 때 이미 죽어 있어 Eden과 함께 사라진다. 캐시에 넣은 객체는 GC를 한 번 버틸 때마다 헤더의 age가 1씩 올라 Survivor 두 칸을 오가고, age 15를 넘기면 Old로 옮겨진다. 살아남은 양이 Survivor에 다 들어가지 못하면 age와 상관없이 바로 Old로 간다.](./promotion-age.svg)

그러니까 캐시가 Old에 있는 건 오래 살아서다. 요청 DTO는 여러 번 읽혀도 요청이 끝나면 죽으니 Young에서 사라진다.

Young GC는 살아 있는 객체만 따라가 옮기고 Eden을 통째로 비운다. 죽은 객체는 들여다보지도 않는다. 그래서 Young GC의 비용은 살아남은 객체가 얼마나 많으냐에 달려 있다. 이렇게 힙을 나누는 근거인 약한 세대 가설은 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 4-07에 적어 두었다.

## 할당이 빨라지면

그럼 오래 살지도 않은 객체가 Old로 가는 경우는 없을까. 4장 마지막 절 「The Role of Allocation」의 계산을 따라가 봤다.

Eden이 400MB이고 초당 100MB를 할당하면 Eden은 4초마다 찬다. Young GC도 4초마다 온다. GC는 정해진 주기로 도는 게 아니라 할당할 자리가 모자랄 때 돈다.

객체가 모두 200ms 안에 죽는다고 하자. GC가 올 때 살아 있는 건 직전 200ms에 만든 20MB뿐이다. Survivor로 갔다가 다음 GC 전에 죽는다. Old로 가는 건 없다.

이번에는 1초 동안 할당이 초당 1GB로 뛰고, 객체 수명은 100ms라고 하자. 평소대로 2초 동안 200MB가 찬 뒤, 남은 200MB가 200ms 만에 찬다. 그중 100MB는 아직 100ms가 안 된 객체다.

50MB짜리 Survivor에는 다 들어가지 않는다. 그래서 이 100MB는 Old로 바로 간다. 곧 죽을 객체인데 Full GC가 올 때까지 거기 남는다. 이걸 조기 승격(premature promotion)이라고 부른다.

## 확인하는 법

age는 몇까지 셀 수 있을까? OpenJDK 25의 `markWord.hpp`는 age에 4비트(`age_bits = 4`)를 준다. 최댓값이 15라서 `MaxTenuringThreshold`의 기본값도 15다.

```sh
java -XX:+PrintFlagsFinal -version | grep -E ' (MaxTenuringThreshold|InitialTenuringThreshold|TargetSurvivorRatio|SurvivorRatio) '
```

`MaxTenuringThreshold` 15, `InitialTenuringThreshold` 7, `TargetSurvivorRatio` 50, `SurvivorRatio` 8이 나와야 한다. `SurvivorRatio` 8은 Eden과 Survivor 하나의 크기 비가 8:1이라는 뜻이다.

객체들이 몇 번째 GC를 지나고 있는지는 `-Xlog:gc+age=trace`로 볼 수 있다. Young GC마다 이런 모양의 줄이 찍힌다.

```text
[gc,age] GC(n) Desired survivor size <바이트> bytes, new threshold 15 (max threshold 15)
[gc,age] GC(n) Age table:
[gc,age] GC(n) - age   1:   <바이트> bytes,   <누적 바이트> total
[gc,age] GC(n) - age   2:   <바이트> bytes,   <누적 바이트> total
```

형식은 `ageTable.cpp`의 출력문을 옮겼고, 바이트 값은 힙 크기와 할당에 따라 달라진다.

`new threshold`는 15로 고정된 값이 아니다. 같은 파일의 `compute_tenuring_threshold`는 age 1부터 크기를 더해 가다가, 합이 desired survivor size(Survivor 용량의 `TargetSurvivorRatio` 50%)를 넘는 age를 다음 임계값으로 잡는다. 한꺼번에 많이 살아남으면 임계값이 1까지 내려가고, GC를 한 번 버틴 객체도 다음 GC에 Old로 간다.

## 같이 몰랐던 것

Young GC가 Old를 다 훑지 않고 Old에서 Young을 가리키는 참조를 어떻게 아느냐는 질문에도 답하지 못했다. 카드 테이블과 쓰기 장벽을 몰랐다. 나중에 찾은 답은 4-12에 정리했다.

어떤 객체가 Young에서 죽을지 근거를 대는 질문도 놓쳤다. 객체 수명을 Young GC 주기와 비교하면 된다. 4초마다 GC가 오는데 객체가 200ms 산다면 Young에서 죽는다.

4장 키워드는 키워드 학습 2편의 4-01부터 4-15까지에 문제로 모아 두었다. 승격 기준은 4-11, 조기 승격의 비용은 4-13이다.

## 아직 모르는 것

운영 중인 서비스의 할당률을 어떤 지표로 볼지 정하지 못했다. 1장에 JDK Mission Control로 본 할당률 그래프가 나오는데, JFR의 어느 이벤트가 이 값을 만드는지는 찾아보지 않았다.

JDK 25에는 헤더를 줄이는 Compact Object Headers(JEP 519)가 들어왔고 기본은 꺼져 있다(`UseCompactObjectHeaders=false`). 헤더가 줄면 age 4비트는 어디로 갈까.

## 참고자료

- 『Optimizing Cloud Native Java』 4장, 「Introducing Mark and Sweep」, 「Representing Objects at Runtime」, 「Weak Generational Hypothesis」, 「The “Classic” HotSpot Heap」, 「The Role of Allocation」
- [OpenJDK 25 markWord.hpp의 age 비트](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/markWord.hpp)
- [OpenJDK 25 ageTable.cpp의 임계값 계산과 로그 출력](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/ageTable.cpp)
- [OpenJDK 25 defNewGeneration.cpp의 desired survivor size](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/serial/defNewGeneration.cpp)
- [OpenJDK 25 gc_globals.hpp의 MaxTenuringThreshold, TargetSurvivorRatio, SurvivorRatio](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gc_globals.hpp)
- [JEP 519: Compact Object Headers](https://openjdk.org/jeps/519)

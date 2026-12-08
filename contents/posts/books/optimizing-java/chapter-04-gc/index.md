---
title: "4장. GC는 어떤 객체를 Old로 보낼까"
description: "Eden 400MB에 초당 100MB를 할당하면 Young GC는 4초마다 온다. 할당이 1초 동안 1GB/s로 뛰면 곧 죽을 객체 100MB가 Old로 밀려 간다. 『Optimizing Cloud Native Java』 4장의 할당 사례를 따라가며 객체 헤더의 age 4비트가 무엇을 세는지 읽었다."
date: 2026-11-15
update: 2026-12-08
tags:
  - 독서
  - JVM
  - GC
---

Eden이 400MB이고 애플리케이션이 초당 100MB를 할당한다면, Eden은 4초마다 찬다. Young GC도 4초마다 온다. 이 계산에는 GC 알고리즘이 하나도 들어가지 않는다. 할당 속도와 Eden 크기만 있으면 된다.

『Optimizing Cloud Native Java』 4장 마지막 절 「The Role of Allocation」에 나오는 사례다. 객체가 모두 200ms 안에 죽는다고 가정하면, GC가 올 때 살아 있는 건 직전 200ms 동안 만든 20MB뿐이다. 이 20MB는 Survivor로 옮겨지고, 4초 뒤 다음 GC 때는 이미 죽어 있다. 이 모델에서는 Old로 가는 객체가 하나도 없다.

그런데 1초 동안 할당이 초당 1GB로 뛰면 이야기가 달라진다. 책은 이 두 번째 사례에서 객체 수명을 100ms로 잡는다. 평소대로 2초 동안 Eden의 절반인 200MB가 찬 뒤, 나머지 200MB가 200ms 만에 찬다. 그중 100MB는 아직 100ms가 지나지 않은 객체다. 50MB짜리 Survivor에 들어갈 수 없으니 JVM은 이 100MB를 Old로 바로 보낸다. 곧 죽을 객체들인데도 Full GC가 올 때까지 Old에 남는다.

무엇이 객체를 Old로 보낼까? 나는 처음에 이 질문에 틀린 답을 두 번 했다.

## GC가 지키는 두 규칙

4장은 GC가 왜 있는지부터 짚는다. 자바는 언어 차원에서 수집기를 제어할 방법을 일부러 주지 않았다. `System.gc()`가 있긴 하지만 책은 각주에서 실용적인 목적으로는 거의 쓸모없다고 적는다. 초기에는 이 때문에 반발이 컸다. 지금은 Rust와 Go 같은 새 시스템 언어도 메모리 관리를 컴파일러나 런타임의 몫으로 본다는 게 저자들의 정리다.

그리고 모든 GC 구현이 지키려는 규칙 두 개를 꺼낸다. 살아 있는 객체는 어떤 경우에도 수집하지 않는다. 쓰레기는 모두 수집한다. 두 규칙의 무게는 같지 않다. 살아 있는 객체를 수집하면 세그멘테이션 폴트나 조용한 데이터 손상이 난다. 쓰레기를 다 못 치우면 최악이라도 메모리가 바닥나 죽는다. 책은 이것도 끔찍하지만 데이터 손상보다는 낫다고 쓴다.

두 번째 규칙에 여유가 있다는 점이 이 장의 나머지를 끌고 간다. Old에 있는 객체는 Full GC가 올 때까지 오래 남아도 된다. 5장의 수집기들은 쓰레기가 충분히 쌓이지 않은 영역을 아예 건너뛰기도 한다.

## 죽은 객체는 치우는 비용이 없다

수집기가 살아 있는 객체를 고르는 방법은 mark and sweep이다. GC 루트(스택의 지역 변수, 정적 필드 같은 것)에서 출발해 참조를 따라가며 닿는 객체에 표시를 하고, 표시가 없는 객체를 쓰레기로 본다. 표시를 남길 자리는 객체마다 붙는 헤더에 있다. HotSpot의 객체는 두 워드짜리 헤더로 시작한다. 첫 워드가 mark word, 둘째가 클래스 메타데이터를 가리키는 klass word다.

여기에 **약한 세대 가설**이 얹힌다. 객체 수명의 분포가 두 봉우리로 나뉜다는 관찰이다. 대부분은 아주 짧게 살고, 일부는 훨씬 오래 산다. 그러면 힙을 짧게 사는 곳과 오래 사는 곳으로 나누고 따로 수집하는 게 맞다. 새 객체는 Eden에 만들고, GC 때 살아남은 것만 다른 곳으로 옮긴 뒤 Eden 전체를 한 번에 비운다.

책은 이 구조의 결과를 이렇게 쓴다.

> it costs nothing at all to collect a dead object

Young GC는 살아 있는 객체만 따라가 옮긴다. 죽은 객체는 들여다보지도 않는다. 그래서 Young GC의 비용은 Eden에 쓰레기가 얼마나 많으냐가 아니라 살아남은 객체가 얼마나 많으냐로 정해진다.

HotSpot의 고전적인 힙은 Eden 옆에 Survivor 두 개를 두고, 살아남은 객체를 둘 사이에서 오가게 한다. 이때 객체가 GC를 몇 번 버텼는지 세어 둔다. 책은 이 값을 "generational count"라고 부른다. 일정 횟수를 넘긴 객체는 오래 살 것으로 보고 Old(tenured)로 보낸다.

![요청마다 만든 DTO는 Young GC가 올 때 이미 죽어 있어 Eden과 함께 사라진다. 캐시에 넣은 객체는 GC를 한 번 버틸 때마다 헤더의 age가 1씩 올라 Survivor 두 칸을 오가고, age 15를 넘기면 Old로 옮겨진다. 살아남은 양이 Survivor에 다 들어가지 못하면 age와 상관없이 바로 Old로 간다.](./promotion-age.svg)

Old에서 Young을 가리키는 참조는 어떻게 찾을까? Young GC 때마다 Old 전체를 훑으면 세대를 나눈 의미가 없다. HotSpot은 **카드 테이블**로 이 문제를 푼다. Old 영역을 512바이트 단위로 나눠 바이트 배열 한 칸씩에 대응시키고, Old 객체의 참조 필드에 값을 쓸 때마다 그 칸을 더럽다고 표시한다. 책에 실린 쓰기 장벽은 한 줄이다.

```text
cards[*oop >> 9] = 0;
```

9비트 시프트가 512바이트 카드를 뜻한다. Young GC는 더러운 카드만 훑어 Old에서 들어오는 참조를 찾는다.

## 할당 속도가 GC를 부른다

4장의 마지막 절이 이 장의 무게중심이다. GC는 정해진 주기로 돌지 않는다. 할당하려는데 빈 공간이 모자랄 때 돈다.

> it is not deterministic and does not occur at a regular cadence

맨 위의 계산이 이 말을 숫자로 바꾼 것이다. 할당이 빨라지면 Eden이 빨리 차고, GC가 자주 오고, 아직 살아 있는 객체가 GC 순간에 더 많이 걸린다. 객체 하나의 수명이 같아도 GC 간격이 줄면 그 객체가 GC를 버티는 횟수는 늘어난다. 저자들은 할당률이 너무 높으면 객체가 이르게 Old로 밀려나는 현상을 **조기 승격**(premature promotion)이라 부르고, 이것이 GC의 간접 효과 가운데 가장 중요하며 많은 튜닝의 출발점이라고 쓴다.

제임스 고슬링이 자바를 "blue collar language"라고 부른 관리형 접근이 여기서도 보인다. 개발자는 객체 하나하나의 수명을 신경 쓰지 않는 대가로 GC를 직접 부르지 못한다. 그 대신 할당을 줄이면 GC 횟수가 줄고, 객체를 짧게 쓰고 버리면 Young에서 끝난다. 개발자가 손댈 수 있는 쪽은 할당이다.

## 확인하는 법

헤더의 age는 몇까지 셀 수 있을까? OpenJDK 25의 `markWord.hpp`는 age에 4비트(`age_bits = 4`)를 준다. 담을 수 있는 최댓값이 15라서 `MaxTenuringThreshold`의 기본값도 15다. 기본값은 플래그로 볼 수 있다.

```sh
java -XX:+PrintFlagsFinal -version | grep -E ' (MaxTenuringThreshold|InitialTenuringThreshold|TargetSurvivorRatio|SurvivorRatio) '
```

`MaxTenuringThreshold` 15, `InitialTenuringThreshold` 7, `TargetSurvivorRatio` 50, `SurvivorRatio` 8이 나와야 한다. `SurvivorRatio` 8은 Eden과 Survivor 하나의 크기 비가 8:1이라는 뜻이다.

객체들이 실제로 몇 번째 GC에 있는지는 `-Xlog:gc+age=trace`로 본다. Young GC마다 이런 모양의 줄이 찍힌다.

```text
[gc,age] GC(n) Desired survivor size <바이트> bytes, new threshold 15 (max threshold 15)
[gc,age] GC(n) Age table:
[gc,age] GC(n) - age   1:   <바이트> bytes,   <누적 바이트> total
[gc,age] GC(n) - age   2:   <바이트> bytes,   <누적 바이트> total
```

형식은 `ageTable.cpp`의 출력문을 그대로 옮겼고, 바이트 값은 힙 크기와 할당에 따라 달라진다. `new threshold`는 고정값이 아니다. 같은 파일의 `compute_tenuring_threshold`는 age 1부터 크기를 더해 가다가 합이 desired survivor size를 넘는 age를 다음 임계값으로 삼는다. desired survivor size는 Survivor 용량에 `TargetSurvivorRatio`(50%)를 곱한 값이다. 그래서 요청 처리 중인 객체가 한꺼번에 많이 살아남으면 `new threshold`가 15에서 1까지 떨어질 수 있다. 그러면 GC를 한 번만 버틴 객체도 다음 GC에 Old로 간다. 조기 승격이 로그에 찍히는 모양이다.

## 처음 틀리게 이해했던 것

Old로 가는 기준을 묻는 질문에 나는 두 번 연속으로 "많이 읽힌 것"이라고 답했다. 자주 쓰는 캐시가 Old에 있으니 자주 읽혀서 옮겨졌다고 생각했다.

GC는 객체를 몇 번 읽었는지 세지 않는다. 헤더에 남는 건 GC를 몇 번 버텼는지다. 캐시가 Old에 있는 이유는 자주 읽혀서가 아니라 오래 살아서다. 요청 DTO를 천 번 읽어도 요청이 끝나면 죽으니 Young에서 사라진다.

비슷한 때에 두 가지를 더 몰랐다. 하나는 Young GC가 Old를 다 훑지 않고도 Old에서 오는 참조를 어떻게 아느냐는 질문이었는데, 카드 테이블과 쓰기 장벽을 몰라 답하지 못했다. 다른 하나는 어떤 객체가 Young에서 죽을지 근거를 대는 질문이었다. 객체의 수명을 Young GC 주기와 비교해야 한다는 생각을 못 했다. 4초마다 GC가 오는데 객체가 200ms 산다면 Young에서 죽는다.

이 장의 키워드를 문제로 다시 풀어 보려면 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 4장 문제로 간다.

## 아직 모르는 것

운영 중인 서비스의 할당률을 어떤 지표로 볼지 정하지 못했다. 책은 1장에서 JDK Mission Control로 본 할당률 그래프를 보여 주는데, JFR의 어느 이벤트가 이 값을 만드는지는 아직 찾아보지 않았다.

JDK 25에는 헤더를 줄이는 Compact Object Headers(JEP 519)가 들어왔고 기본은 꺼져 있다(`UseCompactObjectHeaders=false`). 헤더가 줄어들 때 age 4비트가 어디로 가는지는 아직 읽지 않았다.

## 참고자료

- 『Optimizing Cloud Native Java』 4장, 「Introducing Mark and Sweep」, 「Representing Objects at Runtime」, 「Weak Generational Hypothesis」, 「The “Classic” HotSpot Heap」, 「The Role of Allocation」
- [OpenJDK 25 markWord.hpp의 age 비트](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/markWord.hpp)
- [OpenJDK 25 ageTable.cpp의 임계값 계산과 로그 출력](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/ageTable.cpp)
- [OpenJDK 25 defNewGeneration.cpp의 desired survivor size](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/serial/defNewGeneration.cpp)
- [OpenJDK 25 gc_globals.hpp의 MaxTenuringThreshold, TargetSurvivorRatio, SurvivorRatio](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gc_globals.hpp)
- [JEP 519: Compact Object Headers](https://openjdk.org/jeps/519)

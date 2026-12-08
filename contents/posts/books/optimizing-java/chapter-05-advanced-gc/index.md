---
title: "5장. GC 멈춤을 줄이면 무엇을 내줄까"
description: "배치 작업은 GC가 수십 초 멈춰도 괜찮을 수 있다. 『Optimizing Cloud Native Java』 5장은 수집기를 고르는 기준이 멈춤 시간 하나가 아니라고 말한다. 애플리케이션과 동시에 마킹하려면 무엇이 필요한지 tri-color marking으로 따라가고, G1 region 크기를 책과 OpenJDK 25 소스로 맞춰 봤다."
date: 2026-11-16
update: 2026-12-08
tags:
  - 독서
  - JVM
  - GC
---

GC가 수십 초 동안 멈춰도 아무 문제가 없는 애플리케이션이 있다. 『Optimizing Cloud Native Java』 5장이 든 예는 병렬 배치 작업이다. 정해진 작업 시간 안에만 끝나면 멈춤의 길이는 상관없다. 이런 작업에는 멈춤이 짧은 수집기보다 CPU를 덜 쓰고 처리량이 높은 수집기가 낫다.

4장의 Parallel 수집기는 애플리케이션을 모두 멈추고(STW) 여러 스레드로 빠르게 치운다. 5장은 반대쪽, 애플리케이션이 도는 동안 GC 일을 나눠 하는 수집기들을 다룬다. HotSpot의 기본인 G1, 그리고 Shenandoah와 ZGC다.

멈춤이 짧으면 언제나 좋은 걸까? 짧은 멈춤을 얻으려고 내주는 건 무엇일까?

## 모든 걸 잘하는 GC는 없다

5장 첫 절 「Tradeoffs and Pluggable Collectors」는 자바 명세가 GC를 어떻게 구현할지 정하지 않는다는 데서 시작한다. GC를 아예 안 하는 구현도 있었다. OpenJDK는 수집기를 갈아 끼울 수 있게 만들었고, 같은 프로그램을 수집기만 바꿔 돌려도 의미는 같고 성능만 달라진다.

수집기가 여러 개인 이유를 책은 메모 한 줄로 적는다. GC의 모든 관심사를 한꺼번에 만족시키는 범용 알고리즘은 하나도 없다.

책이 꼽는 관심사는 다섯이다. 멈춤의 길이, 처리량(전체 실행 시간 대비 GC 시간), 멈춤의 빈도, 한 번에 회수하는 양, 멈춤이 고른지 여부. 그리고 멈춤 시간이 지나치게 많은 관심을 받는다고 덧붙인다. 앞의 배치 작업처럼 많은 워크로드에서 멈춤 시간은 쓸모 있는 지표가 아니다.

처리량도 보이는 것보다 까다롭다. 외부 요인으로 애플리케이션이 일을 덜 하면 쓰레기도 덜 나오고, GC 시간 비율도 내려간다. 숫자는 좋아졌지만 애플리케이션이 잘 돌고 있는 건 아니다. 반대로 GC가 객체를 한쪽으로 모아 압축하면 관련된 객체가 가까이 붙어 같은 캐시 라인에서 읽힐 가능성이 커진다. GC에 시간을 조금 더 쓰고 애플리케이션이 빨라질 수도 있다. 책은 이 대목을 "as always, we must measure and not guess"로 맺는다.

## 애플리케이션이 도는 동안 표시하기

STW 수집기는 객체 그래프가 멈춰 있다는 가정 위에서 돈다. 애플리케이션 스레드를 멈춰야 하는데, 책은 여기서 JVM의 비밀 하나를 꺼낸다. JVM은 스레드를 강제로 멈추지 못한다. 각 스레드가 내부 상태가 일관된 지점(**safepoint**)에 스스로 도착해야 하고, JVM은 도착한 스레드가 떠나지 못하게 막을 수만 있다. 그래서 인터프리터와 JIT이 만든 기계어 곳곳에 "멈추라는 요청이 있나" 확인하는 코드가 들어간다.

동시 수집기는 이 멈춤을 줄이려고 마킹을 애플리케이션과 함께 돌린다. 기본 알고리즘은 1978년 다익스트라와 램포트의 **tri-color marking**이다. GC 루트를 회색으로, 나머지를 흰색으로 칠한다. 회색 객체를 하나 골라 흰색 자식이 있으면 그 자식을 회색으로, 없으면 자기를 검은색으로 칠한다. 회색이 남지 않으면 끝이다. 검은색은 살아 있고 흰색은 쓰레기다.

문제는 마킹하는 동안 애플리케이션도 참조를 바꾼다는 점이다.

![루트 R에서 A와 B를 거쳐 C로 가는 그래프를 마킹한다. A가 이미 검은색이 된 뒤에 애플리케이션이 A에서 C를 가리키게 하고, B에서 C로 가던 참조는 지운다. 마킹이 끝나면 C는 흰색으로 남아 수거 대상이 되지만, 검은색 A가 여전히 C를 가리킨다. 쓰기 장벽이 A.f = C를 쓰는 순간 C를 회색으로 칠하면 C도 검은색이 되어 살아남는다.](./tri-color-barrier.svg)

이미 검은색이 된 객체는 다시 보지 않는다. 그 객체가 새로 가리킨 흰색 객체는, 다른 회색 객체에서 오던 길마저 끊기면 마킹이 끝날 때까지 아무도 찾지 못한다. 살아 있는 객체를 수집하는 셈이니 4장의 첫 번째 규칙을 어긴다.

해법은 참조를 쓰는 순간에 GC가 끼어드는 것이다. 4장의 카드 테이블처럼 쓰기마다 붙는 코드, 즉 쓰기 장벽이 여기서도 나온다. 책은 마킹 시작 시점에 살아 있던 것과 그 뒤에 만든 것을 모두 살아 있다고 보는 SATB(snapshot at the beginning)도 같은 절에서 소개한다. 객체를 옮기는 중에도 애플리케이션을 돌리려면 일이 더 붙는다. Shenandoah는 객체마다 새 주소를 가리키는 forwarding pointer를 두고 CAS로 그 주소를 바꾼다. ZGC는 객체 참조 자체에 비트를 심어(colored pointer) 읽을 때마다 확인하는 load barrier를 쓴다.

결국 짧은 멈춤의 값은 애플리케이션이 치른다. 참조를 쓰거나 읽을 때마다 장벽 코드가 돌고, GC 스레드가 애플리케이션과 같은 코어를 나눠 쓴다. 멈추지 않는 대신 늘 조금씩 느려진다.

## G1은 힙을 region으로 나눈다

G1은 세대를 연속된 메모리 공간 대신 같은 크기의 region 묶음으로 만든다. Eden과 Survivor와 Old가 여전히 있지만, 각 세대에 속한 region이 힙 여기저기 흩어져 있어도 된다. 그래서 매번 힙 전체를 치우지 않고 쓰레기가 많은 region만 골라 수집할 수 있다.

region을 고르려면 바깥에서 그 region으로 들어오는 참조를 알아야 한다. G1은 region마다 **Remembered Set**을 두고 이 참조를 기록한다. 4장의 카드 테이블이 Old에서 Young으로 오는 참조를 기록했다면, RSet은 region 단위로 같은 일을 한다. 책은 RSet 때문에 이미 죽은 객체가 다른 죽은 객체의 참조로 살아 있는 것처럼 남는 floating garbage가 늘 수 있다고도 경고한다.

G1의 동작을 정하는 플래그는 `-XX:MaxGCPauseMillis=200`이다. 기본 멈춤 목표가 200ms라는 뜻이다. 책은 힙이 몇 GB 수준이면 실제 멈춤은 이보다 훨씬 짧을 거라고 쓴다. 목표값이지 보장값이 아니다.

컨테이너에서 G1을 쓸 때 주의할 점도 이 절에 있다. 컨테이너에 보이는 코어가 하나뿐이면 G1은 동시에 돌 수 없어 Serial 수집기로 대체된다. 이 판단을 JVM이 어떻게 내리는지는 8장에서 다시 나온다.

## 확인하는 법

책은 region 크기를 이렇게 계산한다고 쓴다. 힙 크기를 2,048로 나누고, 허용되는 region 크기(1MB부터 2의 거듭제곱) 가운데 가까운 아래 값으로 내린다. OpenJDK 25의 `g1HeapRegion.cpp`는 조금 다르다.

```cpp
region_size = clamp(max_heap_size / G1HeapRegionBounds::target_number(),
                    G1HeapRegionBounds::min_size(),
                    G1HeapRegionBounds::max_ergonomics_size());

// Make sure region size is a power of 2. Rounding up since this
// is beneficial in most cases.
region_size = round_up_power_of_2(region_size);
```

`target_number()`는 2,048이고, 자동으로 고를 때의 상한은 32MB, 최솟값은 1MB다. 마지막 줄이 내림이 아니라 올림이다. 최대 힙이 12GB라면 12GB ÷ 2,048 = 6MB이고, 책의 방식이면 4MB, 소스의 방식이면 8MB가 된다.

실제 JVM이 고른 값은 시작 로그에 찍힌다.

```sh
java -Xmx12g -Xlog:gc+init -version
```

출력 가운데 `Heap Region Size:` 줄을 보면 된다. 소스대로라면 `8M`이 나와야 한다.

수집기를 바꿔 가며 멈춤을 비교할 때는 `-Xlog:safepoint`가 GC 로그보다 공평하다. 수집기마다 GC 로그의 형식이 다르지만, safepoint 로그는 멈출 때마다 같은 형식으로 `Total: <나노초> ns`를 남긴다. 같은 힙 크기(`-Xms`와 `-Xmx`를 같게)와 같은 부하에서 이 값의 합과 최댓값을 보고, `/usr/bin/time`으로 user와 sys CPU 시간을 함께 본다. 이 장의 설명대로라면 동시 수집기 쪽이 최대 멈춤은 짧고, 대신 여러 코어에서 쓴 CPU 시간 합은 늘어나야 한다.

## 처음 틀리게 이해했던 것

Oracle JDK와 OpenJDK의 차이를 묻는 질문에 제대로 답하지 못했다. 둘은 같은 소스에서 나오고 라이선스와 지원이 다르다는 게 기본 답인데, 5장에 구체적인 차이가 하나 나온다. 책의 각주에 따르면 Oracle은 Shenandoah를 빌드에 넣지 않고, 다른 OpenJDK 빌드에는 모두 들어 있다. 같은 `-XX:+UseShenandoahGC`가 어떤 JDK에서는 되고 어떤 JDK에서는 안 될 수 있다는 뜻이다.

이 장의 키워드를 문제로 다시 풀어 보려면 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 5장 문제로 간다.

## 아직 모르는 것

region 크기를 왜 올림으로 바꿨는지 소스 주석은 "대부분의 경우 이득"이라고만 적는다. 이 변경이 들어간 JDK 버전과 이유가 적힌 이슈는 아직 찾지 못했다. 책의 설명이 어느 버전 기준인지도 확인하지 못했다.

장벽 비용이 실제로 얼마인지도 모른다. 쓰기 장벽과 load barrier가 JIT이 만든 기계어에 몇 개의 명령으로 들어가는지는 6장의 컴파일 로그를 읽을 수 있게 된 뒤에 볼 생각이다.

## 참고자료

- 『Optimizing Cloud Native Java』 5장, 「Tradeoffs and Pluggable Collectors」, 「JVM Safepoints」, 「Tri-Color Marking」, 「Forwarding Pointers」, 「G1 Heap Layout and Regions」, 「Remembered Sets」, 「JVM Config Flags for G1」, 「Shenandoah」, 「ZGC」
- [OpenJDK 25 g1HeapRegion.cpp의 setup_heap_region_size](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1HeapRegion.cpp)
- [OpenJDK 25 g1HeapRegionBounds.hpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1HeapRegionBounds.hpp)
- Edsger Dijkstra 외, 「On-the-Fly Garbage Collection: An Exercise in Cooperation」, Communications of the ACM 21, 1978
- [JEP 158: Unified JVM Logging](https://openjdk.org/jeps/158)

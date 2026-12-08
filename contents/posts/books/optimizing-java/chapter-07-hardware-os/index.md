---
title: "7장. CPU는 어디서 기다릴까"
description: "L1 캐시에서 값을 읽는 데 4사이클, 메인 메모리까지 가면 167사이클이 걸린다. 7장을 읽으며 TLB와 TLAB, 컨텍스트 스위치의 비용, parallel과 concurrent를 두고 내가 틀렸던 답을 다시 정리했다."
date: 2026-11-17
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 하드웨어
---

L1 캐시에서 값 하나를 읽는 데 4사이클이 걸린다. 메인 메모리까지 가면 167사이클이다. 『Optimizing Cloud Native Java』 7장의 그림 7-2에 실린 숫자다.

## 4와 167 사이

캐시는 메인 메모리가 CPU 클럭을 따라오지 못해서 생겼다. 코어 가까이에 L1과 L2를 두고, 여러 코어가 함께 쓰는 L3를 둔다.

![코어가 값을 읽으려 할 때 L1에 있으면 4사이클, L2면 11사이클, L3면 무작위 접근 기준 38사이클, 메인 메모리까지 가면 167사이클이 걸린다. 요청이 아래로 내려갈수록 막대가 길어진다.](./memory-latency.svg)

이 계단은 자바 코드로도 볼 수 있을 것 같다. 다음 주소를 앞 읽기의 결과로만 알 수 있게 만들면 CPU가 미리 읽어 두지 못하니, 배열 크기를 키울수록 읽기 한 번의 시간이 계단처럼 오를 것이다.

```java
int[] a = new int[n];                     // n을 16KB부터 수백 MB까지 바꾼다
// a 안에 0에서 출발해 모든 칸을 한 번씩 무작위 순서로 도는 순환 경로를 만든다
int next = 0;
long t0 = System.nanoTime();
for (long s = 0; s < steps; s++) next = a[next];   // 다음 주소가 이번 값이다
long nsPerRead = (System.nanoTime() - t0) / steps;
```

여러 코어가 같은 캐시 라인을 맞추는 MESI는 [키워드 학습 3편](/books/keyword-study/03-jit-hardware/)의 7-03에, false sharing은 [JVM 아래를 읽다 1편](/books/under-the-jvm/01-false-sharing/)에 따로 적었다.

## TLB와 TLAB은 사는 곳이 다르다

이름이 비슷해서 같은 계열의 버퍼로 묶어 생각했고, 둘이 무엇이 다르냐는 질문에 답하지 못했다.

TLB는 CPU 안의 하드웨어 캐시다. 가상 주소를 물리 주소로 바꾼 결과를 담아 둔다. TLB가 없으면 페이지 테이블이 L1에 있어도 주소를 하나 찾을 때마다 16사이클이 걸린다고 한다.

TLAB은 HotSpot이 스레드마다 Eden 안에 떼어 주는 할당 구역이다. 스레드가 새 객체를 만들 때 다른 스레드와 경쟁하지 않고 자기 구역에서 포인터만 밀어 할당한다(4-08).

## 스레드를 바꾼 다음

컨텍스트 스위치의 비용을 물었을 때는 스레드를 바꿔 끼우는 시간만 말했다.

그런데 커널 모드로 들어가면 TLB와 다른 캐시가 무효화될 수 있고, 다시 찰 때까지 느린 상태가 이어진다(7-09).

parallel과 concurrent도 섞어 썼다. parallel은 같은 순간에 실제로 함께 실행되는 것이라 코어가 둘 이상 필요하고, concurrent는 코어 하나에서 번갈아 진행돼도 성립한다(7-16).

## 참고자료

- 『Optimizing Cloud Native Java』 7장, 「Memory」, 「Memory Caches」, 「Translation Lookaside Buffer」, 「Branch Prediction and Speculative Execution」, 「Context Switches」, 「Garbage Collection」, 「Mechanical Sympathy」, 그림 7-2
- [vDSO 매뉴얼 페이지](https://man7.org/linux/man-pages/man7/vdso.7.html)
- Livio Soares, Michael Stumm, 「FlexSC: Flexible System Call Scheduling with Exception-Less System Calls」, OSDI 2010
- [Martin Thompson의 Mechanical Sympathy 블로그](https://mechanical-sympathy.blogspot.com/)

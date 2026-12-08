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

L1 캐시에서 값 하나를 읽는 데 4사이클이 걸린다. 메인 메모리까지 가면 167사이클이다. 『Optimizing Cloud Native Java』 7장의 그림 7-2에 실린 숫자다. 같은 읽기 명령인데 데이터가 어디 있느냐에 따라 40배 넘게 차이가 난다.

자바 개발자가 왜 하드웨어를 알아야 하느냐는 질문에 나는 제대로 답하지 못했다.

## 메모리가 CPU를 따라오지 못했다

메인 메모리는 CPU 클럭만큼 빨라지지 못했다. 그래서 CPU 안에 캐시를 넣었다. 코어 가까이에 L1과 L2를 두고, 여러 코어가 함께 쓰는 L3를 둔다. L3는 순차 접근이면 14사이클, 무작위면 38사이클이다.

![코어가 값을 읽으려 할 때 L1에 있으면 4사이클, L2면 11사이클, L3면 무작위 접근 기준 38사이클, 메인 메모리까지 가면 167사이클이 걸린다. 요청이 아래로 내려갈수록 막대가 길어진다.](./memory-latency.svg)

캐시를 여러 코어가 따로 들고 있으면 누가 최신 값을 가졌는지 맞춰야 한다. 이 규칙이 MESI 프로토콜이다([키워드 학습 3편](/books/keyword-study/03-jit-hardware/)의 7-03). 서로 다른 변수가 같은 캐시 라인에 있어서 두 스레드가 서로를 느리게 만드는 false sharing은 [JVM 아래를 읽다 1편](/books/under-the-jvm/01-false-sharing/)에서 따로 따라갔다.

## TLB와 TLAB

TLB와 TLAB이 무엇이 다르냐는 질문에 제대로 답하지 못했다. 이름이 비슷해서 같은 계열의 버퍼로 묶어 생각했다.

TLB는 CPU 안의 하드웨어 캐시다. 가상 주소를 물리 주소로 바꾼 결과를 담아 둔다. TLB가 없으면 페이지 테이블이 L1에 있어도 주소를 하나 찾을 때마다 16사이클이 걸린다고 한다.

TLAB은 HotSpot이 스레드마다 Eden 안에 떼어 주는 할당 구역이다. 스레드가 새 객체를 만들 때 다른 스레드와 경쟁하지 않고 자기 구역에서 포인터만 밀어 할당한다(4-08).

## 컨텍스트 스위치 비용

컨텍스트 스위치의 비용을 물었을 때는 스레드를 바꿔 끼우는 시간만 말했다.

7장에 따르면 비용은 그 뒤에도 남는다. 커널 모드로 들어가면 TLB와 다른 캐시가 무효화될 수 있다. 시스템 콜이 돌아온 뒤에도 캐시가 다시 찰 때까지 느린 상태가 이어진다(7-09).

## parallel과 concurrent

이 둘도 섞어 썼다.

parallel은 여러 일이 같은 순간에 실제로 실행되는 것이다. 그러려면 코어가 둘 이상 있어야 한다. 코어 하나에서 두 일이 번갈아 진행되며 겹쳐 보이면 concurrent다. 5장의 concurrent 수집기는 GC가 애플리케이션과 함께 진행된다는 뜻이고, parallel 수집기는 GC 일을 여러 스레드가 동시에 나눠 한다는 뜻이다(7-16).

## 확인하는 법

캐시 계층은 읽는 데이터의 크기를 바꿔 가며 읽기 한 번의 시간을 재 보면 드러날 것이다. 다음 주소를 앞 읽기의 결과로만 알 수 있게 만들면 CPU가 미리 읽어 두지 못한다.

```java
int[] a = new int[n];                     // n을 16KB부터 수백 MB까지 바꾼다
// a 안에 0에서 출발해 모든 칸을 한 번씩 무작위 순서로 도는 순환 경로를 만든다
int next = 0;
long t0 = System.nanoTime();
for (long s = 0; s < steps; s++) next = a[next];   // 다음 주소가 이번 값이다
long nsPerRead = (System.nanoTime() - t0) / steps;
```

배열이 L1보다 작을 때, L2보다 작을 때, L2보다 클 때 `nsPerRead`가 계단처럼 올라가야 한다. 마지막 계단이 그림 7-2의 메인 메모리 칸이다.

계단의 위치는 CPU마다 다르다. macOS에서는 `sysctl hw.perflevel0.l1dcachesize hw.perflevel0.l2cachesize hw.cachelinesize`로, 리눅스에서는 `lscpu`로 캐시 크기와 캐시 라인 크기를 볼 수 있다.

CPU 사용률을 `us`와 `sy`로 나눠 보는 법은 7-13에 정리했다. 7장 키워드는 키워드 학습 3편의 7-01부터 7-20까지에 모아 두었다.

## 아직 모르는 것

7장 요약에는 캐시 미스 비율이 성능을 가장 먼저 알려 주는 지표가 되었다는 말이 있다. 그런데 내 맥에서 자바 프로세스의 캐시 미스를 무엇으로 세는지 모른다. 리눅스라면 `perf stat`의 캐시 이벤트를 볼 텐데, 컨테이너 안에서도 쓸 수 있는지는 확인하지 못했다.

x86과 ARM이 메모리 접근 순서를 다르게 보장한다는 대목도 있었다(7-07). x86에서 문제없던 자바 코드가 ARM 서버에서 깨진다면 어떤 코드일까. 아직 예를 들지 못한다.

## 참고자료

- 『Optimizing Cloud Native Java』 7장, 「Memory」, 「Memory Caches」, 「Translation Lookaside Buffer」, 「Branch Prediction and Speculative Execution」, 「Context Switches」, 「Garbage Collection」, 「Mechanical Sympathy」, 그림 7-2
- [vDSO 매뉴얼 페이지](https://man7.org/linux/man-pages/man7/vdso.7.html)
- Livio Soares, Michael Stumm, 「FlexSC: Flexible System Call Scheduling with Exception-Less System Calls」, OSDI 2010
- [Martin Thompson의 Mechanical Sympathy 블로그](https://mechanical-sympathy.blogspot.com/)

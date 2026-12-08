---
title: "7장. CPU는 어디서 기다릴까"
description: "소켓 read에서 막힌 스레드가 jstack에 뭐로 찍히냐는 문제에 'jni, s'라고 썼다. TLB와 TLAB도 이름이 비슷해서 같은 거로 묶어 두고 있었다."
date: 2026-11-17
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 하드웨어
---

## jni, s

"소켓 read에서 막힌 스레드는 jstack에 ____로 찍힌다."

내 답은 "jni, s"였다.

답은 RUNNABLE이다. 네이티브 코드로 들어가도 JVM은 스레드 상태값을 바꾸지 않는다. `Thread.State` Javadoc도 RUNNABLE에 운영체제 자원을 기다리는 경우가 들어간다고 적는다. 내가 쓴 S는 커널 쪽 상태(`/proc`의 State)다. 자바 상태를 묻는데 리눅스 상태를 가져다 썼다.

## TLB, TLAB

둘이 뭐가 다르냐는 질문에는 답을 못 했다. 이름이 비슷해서 같은 계열이겠거니 했다.

TLB는 CPU 안의 하드웨어 캐시고, 가상 주소를 물리 주소로 바꾼 결과를 담는다. TLAB은 HotSpot이 스레드마다 Eden 안에 떼어 주는 할당 구역이다. 하나는 CPU에, 하나는 자바 힙에 있다.

컨텍스트 스위치 비용을 물었을 때도 스레드를 바꿔 끼우는 시간만 말했다. 커널 모드를 거치면서 TLB와 캐시가 무효화될 수 있고, 다시 찰 때까지 느린 상태가 이어진다는 게 빠져 있었다(7-09).

문제는 [키워드 학습 3편](/books/keyword-study/03-jit-hardware/)의 7장 문항.

## 참고자료

- 『Optimizing Cloud Native Java』 7장, 「Memory」, 「Memory Caches」, 「Translation Lookaside Buffer」, 「Branch Prediction and Speculative Execution」, 「Context Switches」, 「Garbage Collection」, 「Mechanical Sympathy」, 그림 7-2
- [vDSO 매뉴얼 페이지](https://man7.org/linux/man-pages/man7/vdso.7.html)
- Livio Soares, Michael Stumm, 「FlexSC: Flexible System Call Scheduling with Exception-Less System Calls」, OSDI 2010
- [Martin Thompson의 Mechanical Sympathy 블로그](https://mechanical-sympathy.blogspot.com/)
- [Thread.State Javadoc, Java SE 25](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/Thread.State.html)

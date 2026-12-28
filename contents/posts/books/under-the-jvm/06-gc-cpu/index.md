---
title: "GC 스레드는 넷인데 CPU 시간이 0초라니"
description: "G1 로그에 나란히 찍힌 0.392ms와 0.00s를 따라간다. 어떤 일에 스레드 넷이 붙었고, 어느 구간에서 애플리케이션도 같이 돌 수 있었을까."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - GC
  - Linux
---

```text
GC(0) Using 4 workers of 4
      for evacuation
GC(0) User=0.00s Sys=0.00s Real=0.00s
```

네 명 출근. 근무 시간 0초.

작업 스레드 수와 CPU 시간 사이에 생략한 로그가 하나 있다. 끝에 **0.392ms**가 붙어 있다. 단위가 다르다. 0.000392초를 소수점 아래 두 자리까지만 쓰면 0.00초다. ( 출근은 했다. )

저 세 칸을 찍는 [HotSpot 코드](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gcTraceTime.cpp#L80-L99)를 보니 정말로 `%3.2f`를 썼다. 그 전에 [운영체제에서 받은 값](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/posix/os_posix.cpp#L1516-L1531)부터 시계 눈금 단위다. 저 셋을 보고 CPU를 한 번도 안 썼다고 하면 곤란하다.

그런데 왜 굳이 시간을 세 개나 찍어 놨을까.

## 넷이서 1초씩 일하면

코어가 넉넉하고 작업 스레드 넷이 동시에 1초씩 사용자 모드에서 계산했다고 가정해 보자. 벽시계로는 1초가 지났다. `Real`이다. 네 스레드가 CPU에서 계산한 시간을 합치면 `User`는 4초다. 운영체제가 이 프로세스를 위해 커널 모드에서 일한 CPU 시간은 `Sys`에 잡힌다. 셋을 더하면 안 된다.

지금 내 관심사는 사용자가 얼마나 기다렸느냐다. 넷이 같이 일하고 있었으니 그동안 내 요청도 같이 처리했을까?

```java
public class Pause {
  public static void main(
      String[] args) {
    System.gc();
  }
}
```

macOS의 Temurin 25.0.4.1에서 G1으로 실행한 예제다. 짧은 프로그램에서 동시 마킹을 보려고 [명시적 GC 요청에 동시 수집을 쓰는 옵션](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html)을 켰다. 작업 스레드 수도 지정했다. 앞의 시간은 한 번 실행한 값이다. 같은 명령을 다시 돌렸을 때 첫 정지는 0.343ms였다.

```sh
javac Pause.java
java -Xms64m -Xmx64m -XX:+UseG1GC \
  -XX:ParallelGCThreads=4 \
  -XX:ConcGCThreads=2 \
  -XX:+ExplicitGCInvokesConcurrent \
  -Xlog:gc,gc+task,gc+cpu::none Pause
```

앞에서 본 `GC(0)`부터 순서대로 읽었다. 긴 줄은 꺾고 힙 용량과 반복되는 CPU 줄은 뺐다.

```text
GC(0) Using 4 workers of 4
      for evacuation
GC(0) Pause Young (Concurrent Start)
      ... 0.392ms
GC(1) Concurrent Mark Cycle
GC(1) Using 2 workers of 2
      for marking
GC(1) Pause Remark ... 0.147ms
GC(1) Pause Cleanup ... 0.004ms
GC(1) Concurrent Mark Cycle 1.384ms
```

`Pause` 옆에 `Concurrent`가 떡하니 붙어 있다. 멈췄다는 건지 같이 돌았다는 건지..

![G1이 객체를 옮기는 동안 앱은 멈추고 GC 스레드 넷이 일을 나눈다. 마킹 중에는 두 GC 스레드와 앱이 함께 실행될 수 있다. Remark에서 앱이 다시 멈춘다.](./who-runs.svg)

`GC(0)`에서 G1은 일부 영역을 비우려고 살아 있는 객체를 다른 곳으로 옮긴다. 이때 자바 애플리케이션 스레드를 멈춰 놓고 GC 스레드 넷이 일을 나눠 맡았다. 누가 **나눠서** 하느냐가 병렬(parallel)이다. [Parallel GC](https://docs.oracle.com/en/java/javase/25/gctuning/available-collectors.html)도 이렇게 앱을 멈추고 여러 스레드로 수집한다.

그 정지 구간에서 다음 마킹을 시작할 준비도 했다. 그래서 `Concurrent Start`다. 뒤에 이어지는 `GC(1)`의 마킹 작업에는 둘이 붙었다. 이때는 다른 자바 스레드가 요청을 처리하는 동안에도 GC가 [어떤 객체에 닿을 수 있는지](/books/under-the-jvm/05-gc-roots/) 따라갈 수 있다. 앱의 실행 구간과 GC 작업이 **겹칠 수** 있다는 게 동시(concurrent)다. 마킹을 둘이 나눠서 하면 두 말이 다 맞는다.

대신 앱도 CPU를 쓴다. 코어가 빠듯하면 멈춰 놓지 않아도 서로 기다릴 수 있다. 게다가 [G1의 마킹 사이클](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-g1-garbage-collector1.html) 안에는 남은 표시 작업을 마무리하는 `Pause Remark`와 `Pause Cleanup`도 있다. 맨 끝의 1.384ms에는 앱이 실행될 수 있던 시간까지 들어 있다. 여기에 Remark와 Cleanup을 또 더하면 두 번 세게 된다. 이 예제엔 아예 받아 본 요청이 없다.

## 그럼 리눅스에서 sy가 높았던 건?

가령 리눅스 서버에서 `vmstat`의 `sy`가 뛰었다고 하자. GC가 객체를 따라가고 복사하는 계산은 JVM 프로세스의 사용자 모드에서도 잘만 돈다. 반대로 GC가 쉬는 중에도 커널은 [소켓에서 데이터를 읽어 자바 쪽에 복사](/books/under-the-jvm/03-blocking-io/)할 수 있다. TCP로 보낸 한 덩어리를 애플리케이션이 꼭 한 번에 읽는다는 [보장도 없다](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.7). 같은 양을 작은 버퍼로 잘라 읽느라 시스템 콜이 늘었을 수도 있다.

이 가정을 확인할 때는 먼저 범위를 좁힌다. 아래는 리눅스에서 쓸 절차다. `PID`에는 확인할 JVM의 프로세스 번호를 넣는다.

```sh
vmstat -t 1
```

다른 터미널에서 같은 시간에 실행한다.

```sh
pidstat -u -t -p "$PID" 1
```

[vmstat](https://man7.org/linux/man-pages/man8/vmstat.8.html)의 첫 보고는 부팅 후 평균이라 건너뛴다. 다음 줄의 `sy`도 시스템 전체 값이다. 같은 초에 [pidstat](https://man7.org/linux/man-pages/man1/pidstat.1.html)의 해당 JVM에서 `%system`이 늘었는지, 늘었다면 어느 스레드였는지 본다. 두 도구가 퍼센트를 내는 기준도 달라서 숫자끼리 바로 뺄 수 없다.

GC 로그에는 `'-Xlog:gc*,safepoint:file=gc.log:time,uptime'`처럼 시각을 남겨 둔다. 수집이 뜸한데 소켓을 읽는 스레드에서만 커널 시간이 늘었다면 읽기 호출 횟수와 한 번에 읽은 바이트부터 본다. 반대로 긴 정지와 함께 `gc,cpu`의 `Sys`도 반복해서 커진다면 [힙을 늘리며 운영체제에서 메모리를 받아 온 비용](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-garbage-collector-tuning.html)도 확인할 만하다. 그때는 같은 시각에 실제로 힙의 커밋 크기가 늘었는지 대조한다.

맨 위의 `Sys`조차 그 짧은 구간에 **프로세스 전체**가 쓴 커널 시간이었다. 그중 몇 초가 저 네 명의 몫이었냐고? 저 줄에는 스레드 번호가 없다.

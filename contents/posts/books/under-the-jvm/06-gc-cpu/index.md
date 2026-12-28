---
title: "G1 로그에서 애플리케이션이 멈춘 시간 읽기"
description: "G1 로그에 Pause Young (Concurrent Start)라고 적혀 있다. 동시 마킹을 시작할 때 멈춘 시간과 마킹이 다 끝날 때까지 걸린 시간을 따로 읽어 봤다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - GC
  - Linux
---

```text
GC(0) Pause Young (Concurrent Start)
   (System.gc()) 2M->1M(64M) 0.392ms
```

[『자바 최적화』 5장](/books/optimizing-java/chapter-05-advanced-gc/)을 읽고 G1은 애플리케이션이 도는 동안 마킹을 한다고 적었다. 그 문장대로면 `Concurrent`는 알겠는데 바로 앞의 `Pause`가 걸린다. 저 0.392ms 동안에는 애플리케이션이 멈춰 있었다는 얘기다.

이때 실행한 `Pause.java`다.

```java
public class Pause {
  public static void main(
      String[] args) {
    System.gc();
  }
}
```

macOS의 Temurin 25.0.4.1에서 G1을 쓰고, [`System.gc()`로 동시 수집을 요청하는 옵션](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html)을 켰다. GC 스레드 수를 지정하는 옵션이 둘이다. [parallel과 concurrent](/books/keyword-study/03-jit-hardware/)를 로그에서도 구별할 수 있게 `ParallelGCThreads`에 4, `ConcGCThreads`에 2를 줬다.

```sh
javac Pause.java
java -Xms64m -Xmx64m -XX:+UseG1GC \
  -XX:ParallelGCThreads=4 \
  -XX:ConcGCThreads=2 \
  -XX:+ExplicitGCInvokesConcurrent \
  -Xlog:gc,gc+task,gc+cpu::none Pause
```

긴 줄은 꺾어서 옮겼다. 먼저 `GC(0)`이 붙은 세 줄이다.

```text
GC(0) Using 4 workers of 4
      for evacuation
GC(0) Pause Young (Concurrent Start)
   (System.gc()) 2M->1M(64M) 0.392ms
GC(0) User=0.00s Sys=0.00s Real=0.00s
```

`for evacuation` 앞에 4가 찍혔다. `evacuation`은 비울 영역에서 살아 있는 객체를 다른 영역으로 옮기는 일이다. 애플리케이션을 멈춰 놓고 이 일을 GC 스레드 4개가 나눠서 했다. 병렬(parallel)이라는 말에서 같이 일하는 건 이 네 스레드다. [Parallel GC](https://docs.oracle.com/en/java/javase/25/gctuning/available-collectors.html)도 애플리케이션을 멈춰 놓고 수집한다.

괄호 안의 `Start`는 이때 G1이 [동시 마킹을 시작한다는 뜻이다](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-g1-garbage-collector1.html). 마킹을 하는 스레드 수는 그다음 번호인 `GC(1)`에 나온다. 반복되는 CPU 시간 두 줄은 생략했다.

```text
GC(1) Concurrent Mark Cycle
GC(1) Using 2 workers of 2
      for marking
GC(1) Pause Remark
   1M->1M(64M) 0.147ms
GC(1) Pause Cleanup
   1M->1M(64M) 0.004ms
GC(1) Concurrent Mark Cycle 1.384ms
```

`for marking`에는 2가 찍혔다. GC 스레드 둘이 [어떤 객체까지 참조가 이어지는지](/books/under-the-jvm/05-gc-roots/) 찾는 동안 애플리케이션 스레드도 실행할 수 있다. 여기서 동시(concurrent)라고 할 때는 GC와 애플리케이션 얘기다. 마킹을 두 스레드가 나눠서 하면 병렬이면서 동시인 셈이다. 다만 CPU가 모자라면 애플리케이션을 멈추지 않아도 스레드끼리 CPU를 기다리는 시간은 생긴다.

![G1이 객체를 옮길 때는 앱이 멈춘다. 이어지는 동시 마킹 중에는 앱도 실행할 수 있고 Remark 때 다시 멈춘다.](./who-runs.svg)

`GC(1)`의 첫 줄부터 마지막 줄까지 1.384ms가 걸렸다. 그 안에서도 마킹을 마무리하는 `Remark`에서 0.147ms, 뒤이은 `Cleanup`에서 0.004ms를 더 멈췄다. 1.384ms에는 애플리케이션이 실행될 수 있었던 시간도 들어 있다.

`GC(0)`부터 `Pause`가 붙은 시간만 더하면 `0.392 + 0.147 + 0.004 = 0.543ms`다. 같은 명령으로 한 번 더 실행했을 때는 첫 정지부터 0.343ms가 나왔다. 요청을 처리하는 코드가 없으니 이걸로 응답이 얼마나 늦어질지는 알 수 없다.

## 정지 시간 바로 아래의 CPU 시간

`GC(0)`에서는 0.392ms가 걸렸다는데 바로 밑에는 `Real=0.00s`라고 돼 있다. 초로 바꾸면 0.000392초니까 몇 자리까지 출력하는지가 궁금해서 [HotSpot 소스](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gcTraceTime.cpp#L80-L99)를 봤다.

```cpp
"User=%3.2fs Sys=%3.2fs Real=%3.2fs"
```

세 값 다 소수점 아래 두 자리까지만 출력한다. 그 전에 [`os::getTimesSecs`](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/posix/os_posix.cpp#L1516-L1531)에서 시간을 받아 올 때부터 운영체제가 센 틱을 초로 환산한다. 저 정도로 짧은 구간에서 0.00이라고 찍힌 걸 보고 CPU를 얼마나 썼는지 구하기는 어렵다.

`Real`은 실제로 흐른 시간이고 `User`와 `Sys`는 그사이 JVM 프로세스 전체가 사용자 모드와 커널 모드에서 각각 쓴 CPU 시간이다. 가령 코어 4개에서 스레드 4개가 동시에 사용자 모드로 1초씩 계산했다면 1초가 지나는 동안 `User`는 4초가 될 수 있다. `Real`에 `User`와 `Sys`를 더해서 정지 시간을 구할 수는 없다.

## 리눅스에서 보는 sy

`Sys`에 들어갈 만한 일로 [3편에서 본 소켓 `read`](/books/under-the-jvm/03-blocking-io/)가 있다. 데이터가 올 때까지 스레드가 자는 동안은 CPU를 쓰지 않는다. 깨어난 다음 커널이 소켓에서 읽은 데이터를 사용자 버퍼로 복사하는 데는 CPU를 쓴다. GC를 한 번도 안 해도 이 시간은 늘 수 있다.

리눅스에서 `vmstat`의 `sy`가 높을 때는 우선 어느 프로세스가 커널에서 CPU를 썼는지부터 찾아야 한다. 여기서부터는 리눅스에서 확인할 방법만 적었다. 두 터미널에서 아래 명령을 하나씩 동시에 실행한다. `PID`에는 JVM의 프로세스 번호를 넣는다.

```sh
vmstat -t 1
```

```sh
pidstat -u -t -p "$PID" 1
```

[`vmstat`](https://man7.org/linux/man-pages/man8/vmstat.8.html)에서 첫 줄의 CPU 사용률은 부팅 후 평균이라 건너뛴다. 다음 줄부터 `sy`가 높았던 시각을 찾아 [`pidstat`](https://man7.org/linux/man-pages/man1/pidstat.1.html)에서 같은 시간대에 JVM의 `%system`도 늘었는지, 어느 스레드에서 늘었는지 본다. `sy`는 시스템 전체 값이라 두 퍼센트를 그대로 빼서 비교할 수는 없다.

GC 로그에도 `'-Xlog:gc*,safepoint:file=gc.log:time,uptime'`으로 시각을 남겨 두면 같은 초에 GC가 있었는지 맞춰 볼 수 있다. 긴 정지 때마다 `Sys`가 같이 늘었다면 [힙을 늘리며 운영체제에서 메모리를 받아 오는 데](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-garbage-collector-tuning.html) 시간이 걸렸을 수 있다. 그 구간에 JVM이 실제로 쓸 수 있게 확보한 힙 크기(committed)도 늘었는지 대조해 본다.

GC는 뜸한데 소켓을 읽는 스레드의 `%system`만 늘었다면 한 번에 몇 바이트씩 읽었는지와 호출 횟수를 같이 본다. [TCP에서는 보낸 쪽이 한 번에 쓴 만큼 받는 쪽이 한 번에 읽는다는 보장이 없다.](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.7) 전송량이 똑같아도 작은 버퍼로 여러 번 나눠 읽었다면 커널에 `read`를 요청한 횟수는 달라진다.

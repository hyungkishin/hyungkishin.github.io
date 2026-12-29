---
title: "G1 로그에 같이 찍힌 0.392ms와 Real=0.00s"
description: "System.gc()를 한 번 불렀더니 GC 번호가 두 개 나왔다. 두 번째 GC에서 애플리케이션이 멈춘 시간을 찾으려면 Remark와 Cleanup에 찍힌 시간을 더해야 한다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - GC
  - Linux
---

`User=0.00s Sys=0.00s Real=0.00s`. CPU를 얼마나 썼나 보겠다고 옵션을 하나 더 줬는데 셋 다 0이다. 바로 윗줄에는 0.392ms 걸렸다고 찍혀 있고.

[표 두 장을 가지고 GC를 할 때](/books/under-the-jvm/05-gc-roots/)는 `System.gc()`를 두 번 불렀다. 이번엔 이거 하나만 남겼다.

```java
public class Pause {
  public static void main(
      String[] args) {
    System.gc();
  }
}
```

```sh
javac Pause.java
java -Xms64m -Xmx64m -XX:+UseG1GC \
  -XX:ParallelGCThreads=4 \
  -XX:ConcGCThreads=2 \
  -XX:+ExplicitGCInvokesConcurrent \
  -Xlog:gc,gc+task,gc+cpu::none Pause
```

macOS의 Temurin 25.0.4.1에서 Serial 대신 G1을 쓰고 [`ExplicitGCInvokesConcurrent`](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html)를 줬다. `System.gc()`로 동시 수집을 요청하려고 넣은 옵션이다. 위에 0이 세 개 나온 건 `gc+cpu`를 켜서고. 긴 줄은 꺾었다.

```text
GC(0) Using 4 workers of 4
      for evacuation
GC(0) Pause Young (Concurrent Start)
   (System.gc()) 2M->1M(64M) 0.392ms
GC(0) User=0.00s Sys=0.00s Real=0.00s
```

0.392ms면 초로는 0.000392다. 이걸 소수점 둘째 자리까지만 찍었나 싶어서 [HotSpot 소스](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gcTraceTime.cpp#L80-L99)를 열었다.

```cpp
"User=%3.2fs Sys=%3.2fs Real=%3.2fs"
```

맞다. 그런데 `%3.2f`를 `%3.6f`로 바꿔 놓는다고 `Real` 옆에 0.000392가 나올 것 같지는 않다. [`os::getTimesSecs`](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/posix/os_posix.cpp#L1516-L1531)에선 그전에 이미 운영체제가 틱 단위로 센 값을 초로 바꿔서 가져왔다.

`Real`은 그동안 흐른 시간이다. `User`는 JVM 프로세스가 사용자 모드에서 쓴 CPU 시간, `Sys`는 커널 모드에서 쓴 CPU 시간이다. 첫 줄에 나온 스레드 네 개가 코어 하나씩 차지하고 사용자 모드에서 1초 내내 일했다고 치면 1초 지나는 동안 `User`는 벌써 4초다. 저렇게 0만 셋 찍혀서는 네 개가 얼마씩 썼는지는커녕 다 더해서 얼마나 썼는지도 모르겠다.

## Concurrent 앞에 Pause가 붙었다

[『자바 최적화』 5장](/books/optimizing-java/chapter-05-advanced-gc/)에선 G1이 애플리케이션을 돌려 놓고 같이 마킹을 한다고 했다. 로그에 `Concurrent`는 찾았는데 옆에 `Pause`가 붙어 있다. 그 아래로 조금만 더 내려가면 번호까지 바뀐다. `User`로 시작하는 두 줄은 뺐다.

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

`System.gc()` 한 번에 `GC(0)`하고 `GC(1)`이 다 나왔다. 위에 `Pause Young` 옆 괄호를 마저 읽으면 `Concurrent Start`다. [마킹을 시작하는 일](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-g1-garbage-collector1.html)을 Young GC 할 때 같이 해 놓는다. 이때는 애플리케이션을 세워 놓고 비울 영역에서 살아 있는 객체를 딴 데로 옮긴다. `for evacuation`에 네 개를 썼다는 게 이 일이다.

그런데 애플리케이션을 다시 돌려 놓은 다음에도 스레드를 하나만 쓰는 게 아니다. `GC(1)`의 `for marking`에 둘이라고 돼 있다. 내가 `ParallelGCThreads`에 4를 주고 `ConcGCThreads`에 2를 줬는데, 그럼 뒤에 둘이 나눠서 하는 일도 병렬 아닌가?

![네 스레드가 객체를 옮길 때는 애플리케이션이 멈춘다. 두 스레드가 마킹하는 동안 실행할 수 있고 Remark에서 다시 멈춘다.](./who-runs.svg)

[코어 하나에서 parallel하고 concurrent 중에 어느 쪽이 가능하냐는 문제를 틀렸다](/books/keyword-study/03-jit-hardware/). 여기서도 같이 돈다는 말에 누구하고 같이 도는지가 빠졌다.

[Parallel GC](https://docs.oracle.com/en/java/javase/25/gctuning/available-collectors.html)처럼 애플리케이션을 다 세워 놔도 GC 스레드끼리는 코어를 하나씩 쓰면서 동시에 일할 수 있다. 이걸 병렬이라고 한다. 책에서 G1이 같이 돈다고 한 상대는 애플리케이션이다. 실행할 자리가 하나뿐이라 GC 하다 애플리케이션 돌리다 해도 둘 다 진행은 한다. 이게 동시(concurrent)고, 자리가 더 있어 마킹하는 둘이 같은 순간에 일을 하면 그 일은 병렬로도 하는 거다. 이 로그엔 몇 개를 썼는지만 있지 어느 순간에 코어를 몇 개나 썼는지는 안 나온다.

`GC(1)` 첫 줄하고 맨 끝 줄이 똑같이 `Concurrent Mark Cycle`이다. 그 사이에 `Remark`로 마킹을 마무리하느라 0.147ms, `Cleanup` 때 0.004ms를 멈췄다. 맨 끝에 1.384ms라고 찍을 땐 그 두 번 멈춘 시간도 벌써 들어가 있다. 애플리케이션이 돌 수 있던 시간까지 다 해서.

멈춘 것만 더하면 `0.392 + 0.147 + 0.004 = 0.543ms`다. 같은 명령으로 다시 띄웠더니 맨 앞 숫자부터 0.343으로 달라졌다. 저 `main`은 요청 한 건도 안 받으니 이걸 가지고 응답 시간이 얼마나 늘었다고 할 수도 없다.

## vmstat에서 GC를 찾는다면

[`vmstat`에서 `us`가 높으면 애플리케이션이나 GC, `sy`가 높으면 시스템 콜이나 문맥 교환을 의심한다고 했다](/books/keyword-study/03-jit-hardware/). 그러고 보니 GC 로그에다 굳이 `Sys`를 따로 찍어 주고 있었다. GC 하다가 [힙을 더 쓰려고 운영체제에 메모리를 요청하면](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-garbage-collector-tuning.html) 그 일은 커널에서 해 준다.

그렇다고 `sy`가 올랐을 때 GC 로그만 뒤져 봐야 옆에서 다른 프로세스가 CPU 쓴 건 찾을 수가 없다. 리눅스라면 두 터미널에 하나씩 띄워 놓고 같은 시각을 보겠다. `PID`에는 JVM 프로세스 번호를 넣는다. 여기서부터는 리눅스에서 따로 재 본 값이 없다.

```sh
vmstat -t 1
```

```sh
pidstat -u -t -p "$PID" 1
```

[`vmstat`](https://man7.org/linux/man-pages/man8/vmstat.8.html) 첫 줄은 부팅하고 여태까지 평균이니 넘기고 그다음부터 `sy`가 높은 초를 고른다. [`pidstat`](https://man7.org/linux/man-pages/man1/pidstat.1.html)에서 그동안 JVM 스레드 중에 `%system`을 많이 쓴 게 있나 본다. 한쪽은 장비 전체고 한쪽은 스레드라 두 퍼센트를 빼서 나머지가 얼마라고 할 수는 없다.

GC 로그도 `'-Xlog:gc*,safepoint:file=gc.log:time,uptime'`으로 시각을 남겨야 저 1초 사이에 GC를 했는지 맞춰 볼 수 있다. 긴 정지 때마다 `Sys`도 컸다면 그때마다 JVM이 쓸 수 있게 확보한 힙(committed)이 늘었는지 보겠다. 아까처럼 `-Xms64m -Xmx64m`로 띄워 놓고 힙을 늘리느라 그랬다고 하면 앞뒤가 안 맞고.

반대로 GC는 뜸한데 [소켓 읽는 스레드](/books/under-the-jvm/03-blocking-io/)에서만 `%system`이 올랐다면 `read`를 몇 번이나 불렀는지가 궁금하다. 응답 기다리느라 잘 때는 CPU를 안 쓰지만 받아 온 걸 커널에서 사용자 버퍼로 복사할 때는 쓴다. [TCP로 한 번에 보냈다고 받는 쪽에서도 한 번에 읽어 가는 건 아니다](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.7). 8KiB를 받는데 한 번에 1KiB씩밖에 못 담으면 꽉꽉 채워 받아도 `read`를 여덟 번은 불러야 한다.

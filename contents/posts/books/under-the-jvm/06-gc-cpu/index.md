---
title: "G1 로그의 GC(0)과 GC(1)"
description: "Serial GC에서는 표 한 장 뺄 때마다 GC 번호가 바뀌었다. G1으로는 System.gc() 한 줄만 실행했는데 GC(0)하고 GC(1)이 다 나왔다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - GC
  - Linux
---

`GC(0)`에 0.392ms, `GC(1)` 맨 밑에 1.384ms. 애플리케이션이 얼마나 멈췄는지 보려는데 앞에는 `Pause`가 붙어 있고 뒤에는 `Concurrent Mark Cycle`이라고 돼 있다.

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

[표 두 장을 배열에서 뺄 때](/books/under-the-jvm/05-gc-roots/)는 한 장에 한 번씩 `System.gc()`를 불렀다. 이번엔 한 번만 불렀는데도 번호가 두 개다. 그때는 Serial GC였고 이번엔 G1에 [`ExplicitGCInvokesConcurrent`](https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html)를 줬다. `System.gc()`로 동시 수집을 요청하는 옵션이다. macOS의 Temurin 25.0.4.1에서 나온 로그다. 긴 줄은 꺾고 `GC(1)`에서 `User`로 시작하는 두 줄은 뺐다.

```text
GC(0) Using 4 workers of 4
      for evacuation
GC(0) Pause Young (Concurrent Start)
   (System.gc()) 2M->1M(64M) 0.392ms
GC(0) User=0.00s Sys=0.00s Real=0.00s
```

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

[『자바 최적화』 5장](/books/optimizing-java/chapter-05-advanced-gc/)에선 애플리케이션이 도는 동안 G1이 마킹을 같이 한다고 했다. `Concurrent`까지는 알겠는데 앞에 `Pause`가 붙었다. 같이 한다면서 시작할 때는 멈춰 놓고 한다.

`GC(0)` 첫 줄에 `for evacuation`이라고 돼 있다. 비울 영역에 있는 객체 중에 살아 있는 것들을 다른 데로 옮기는 일이다. 옮기는 동안 애플리케이션은 0.392ms간 멈춰 있었다. [동시 마킹을 시작하는 일](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-g1-garbage-collector1.html)도 이때 해 둔다. 그래서 괄호 안에 `Start`가 붙었다. 시작한 마킹이 끝날 때까지 따라가려면 번호가 바뀐 다음 줄부터 봐야 한다.

`ParallelGCThreads`에 4를 줬더니 네 개가 나눠서 옮겼다. GC 스레드끼리 일을 나눠서 동시에 하는 게 병렬(parallel)이다. [Parallel GC](https://docs.oracle.com/en/java/javase/25/gctuning/available-collectors.html)도 이렇게 애플리케이션을 세워 놓고 여러 스레드가 수집한다. 그런데 그 밑에 `GC(1)`의 `for marking`을 보면 `ConcGCThreads`에 준 대로 두 개다. 둘이 같이 마킹하는 것도 병렬인데.

![G1의 객체 이동, 동시 마킹, Remark 때 애플리케이션을 실행할 수 있는 구간](./who-runs.svg)

[코어가 하나일 때 parallel하고 concurrent 중에 뭐가 되느냐](/books/keyword-study/03-jit-hardware/)는 걸 틀린 적이 있다. 책에서 같이 돈다고 한 건 애플리케이션하고 GC였다. 두 스레드가 어느 객체까지 참조가 이어지는지 표시하는 동안 애플리케이션도 실행할 수 있다. 코어 하나를 번갈아 써도 이건 동시(concurrent)고, 여유가 있어서 GC 스레드 둘이 동시에 마킹까지 하면 병렬이기도 하다. 코어가 모자라면 멈춰 놓지 않아도 CPU 차례를 기다려야 하고.

마킹을 마무리하는 `Remark` 때 0.147ms, `Cleanup` 때 0.004ms를 더 멈췄다. 마지막 줄의 1.384ms는 위로 쭉 올라가서 똑같이 `Concurrent Mark Cycle`이라고 적힌 데서부터 잰 거다. 그 안에 두 번 멈춘 시간도 있고 애플리케이션이 돌 수 있던 시간도 있다.

그래서 멈춘 시간을 더하려면 `GC(1)`에선 저 두 줄만 가져다 `GC(0)`의 `Pause Young`에 더하면 된다. `0.392 + 0.147 + 0.004 = 0.543ms`다. 같은 명령으로 다시 돌렸을 때는 첫 정지부터 0.343ms였다. ( 저 `main`은 요청을 받지도 않는다. 응답이 얼마나 늦어질지는 모른다. )

## 0.392ms 밑에 0.00s

```text
User=0.00s Sys=0.00s Real=0.00s
```

0.392ms면 0.000392초니까 소수점 둘째 자리까지만 찍으면 0.00이겠다 싶어서 [찍는 부분](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gcTraceTime.cpp#L80-L99)을 봤다.

```cpp
"User=%3.2fs Sys=%3.2fs Real=%3.2fs"
```

둘째 자리까지가 맞다. 그런데 출력하는 자릿수만 늘려도 `0.000392`가 나오긴 어렵겠다. 그 전에 [`os::getTimesSecs`](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/posix/os_posix.cpp#L1516-L1531)에서 운영체제가 세 놓은 틱을 초로 환산해서 가져온다.

`Real`은 실제로 흐른 시간이다. `User`하고 `Sys`에는 JVM 프로세스 전체가 사용자 모드에서 쓴 CPU 시간과 커널 모드에서 쓴 CPU 시간이 각각 들어간다. 아까 네 스레드가 코어 하나씩 잡고 사용자 모드에서 꼬박 1초씩 일했다고 치면 `Real`은 1초인데 `User`는 4초다. 저 0.00 세 개로는 CPU를 얼마나 썼는지 알 수가 없다.

## vmstat의 sy

`vmstat`에서 `us`가 높으면 애플리케이션이나 GC가 CPU를 많이 쓴 거고 `sy`가 높으면 시스템 콜이나 컨텍스트 스위치를 의심한다고 했었다. 그런데 위에선 GC를 하는 동안에도 `Sys`를 따로 찍어 준다. 가령 GC 도중에 힙을 늘리느라 [운영체제에서 메모리를 받아 오면](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-garbage-collector-tuning.html) 여기에도 시간이 든다.

더구나 `vmstat`에는 어느 프로세스가 썼는지도 안 나온다. 리눅스에서 확인한다면 두 터미널에 하나씩 이렇게 띄워 두겠다. `PID`는 JVM의 프로세스 번호다. 리눅스에서 따로 재 보진 않았다.

```sh
vmstat -t 1
```

```sh
pidstat -u -t -p "$PID" 1
```

[`vmstat`](https://man7.org/linux/man-pages/man8/vmstat.8.html) 첫 줄의 CPU 사용률은 부팅 후 평균이라 건너뛰고, 그다음부터 `sy`가 높은 시각에 [`pidstat`](https://man7.org/linux/man-pages/man1/pidstat.1.html)에서 JVM의 어느 스레드가 `%system`을 많이 썼는지 본다. 시스템 전체하고 스레드 하나라서 퍼센트끼리 빼 봐야 안 맞는다.

`'-Xlog:gc*,safepoint:file=gc.log:time,uptime'`으로 GC 로그에도 시각을 찍어 두면 그때 GC를 했는지 맞춰 볼 수 있다. 긴 정지 때마다 `Sys`가 늘었다면 메모리를 더 받아 오느라 그랬는지, 그때 JVM이 쓸 수 있게 확보한 힙(committed)도 커졌는지 같이 보겠다.

GC는 뜸하고 [3편의 소켓 `read`](/books/under-the-jvm/03-blocking-io/)를 하는 스레드에서만 `%system`이 늘었다 치자. 데이터가 안 와서 자고 있는 동안엔 CPU를 안 쓴다. 데이터가 와서 커널이 사용자 버퍼에 복사할 때는 쓴다. [TCP로 한 번에 보냈다고 받는 쪽도 한 번에 다 읽어 가는 건 아니니](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.7) 받은 바이트 수가 똑같아도 버퍼가 작으면 여러 번 읽어야 한다. 나눠 읽은 만큼 `read`를 더 불렀을 테니 호출 횟수랑 한 번에 읽어 간 바이트 수를 같이 보고 싶다.

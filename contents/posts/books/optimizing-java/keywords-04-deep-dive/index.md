---
title: "성능 키워드 방어집 4편: false sharing, ALU, blocking I/O를 직접 돌려 보다"
description: "M4 Pro의 cache line은 128바이트라는데 두 카운터를 64바이트만 떼어 놓아도 충돌이 사라졌다. 3편에서 30초 답으로 넘긴 세 질문을 노트북에서 직접 돌린 출력으로 다시 답한다."
date: 2026-12-07
update: 2026-12-07
tags:
  - 독서
  - JVM
  - 하드웨어
  - 면접
---

[3편](/books/optimizing-java/keywords-03-jit-hardware/)에서 세 질문은 30초 답만 하고 넘어갔다.

- false sharing은 왜 생기고 어떻게 막는가?
- ALU는 어떤 연산을 하는가?
- blocking I/O는 왜 blocking이 되는가?

세 답 모두 책에 있는 문장이다. 그런데 꼬리질문이 "그거 직접 확인해 봤어요?"로 오면 답할 거리가 없다. 이번에는 셋 다 내 노트북에서 돌렸다. 환경은 Apple M4 Pro(코어 12개, 성능 코어 8개와 효율 코어 4개), macOS, Temurin 25.0.4.1이다.

## false sharing은 왜 생기고 어떻게 막는가

30초 답은 3편과 같다. **서로 다른 변수가 같은 cache line에 있으면, 코어들이 각자 자기 변수만 써도 MESI 무효화가 라인 단위로 일어나 서로의 캐시를 계속 무효화한다.** 막는 법은 두 변수를 다른 라인으로 떼어 놓는 패딩이다.

그럼 얼마나 떼어 놓아야 할까? 먼저 이 노트북의 cache line 크기부터 물어봤다.

```text
$ sysctl hw.cachelinesize hw.l1dcachesize
hw.cachelinesize: 128
hw.l1dcachesize: 65536
```

128바이트다. 3편에서 `ContendedPaddingWidth`의 기본값이 64가 아니라 128인 이유를 확인하지 못했다고 적었는데, 적어도 이 기계에서는 OS가 알려 주는 라인 크기부터 128이다.

### 간격을 바꿔 가며 재기

두 스레드가 `AtomicLongArray`의 서로 다른 칸을 1억 번씩 쓴다. 칸 사이 간격만 바꾸고 두 스레드가 모두 끝날 때까지 걸린 시간을 잰다.

```java
public class FalseSharing {
    static final long ITERATIONS = 100_000_000L;

    public static void main(String[] args) throws Exception {
        int gap = Integer.parseInt(args[0]);          // 두 카운터 사이의 long 개수
        AtomicLongArray counters = new AtomicLongArray(64);
        Thread a = new Thread(() -> count(counters, 0));
        Thread b = new Thread(() -> count(counters, gap));
        long start = System.nanoTime();
        a.start(); b.start();
        a.join(); b.join();
        long elapsedMs = (System.nanoTime() - start) / 1_000_000;
        System.out.printf("gap=%3d bytes  %5d ms%n", gap * 8, elapsedMs);
    }

    static void count(AtomicLongArray counters, int index) {
        for (long i = 0; i < ITERATIONS; i++) {
            counters.set(index, counters.get(index) + 1);   // volatile 쓰기
        }
    }
}
```

`set`은 volatile 쓰기라서 JIT이 값을 레지스터에 쥐고 마지막에 한 번만 쓰는 식으로 바꾸지 못한다. 매 반복이 실제로 메모리에 쓴다. 한 칸은 한 스레드만 쓰니 `get`과 `set` 사이가 원자적이지 않아도 결과가 틀리지 않는다.

처음 돌린 결과는 쓸 수가 없었다. 간격 64바이트를 9번 돌리니 정렬한 값이 이랬다.

```text
gap=64B: 172 174 175 176 216 315 317 334 363
```

같은 조건인데 170ms대와 310ms대로 두 갈래가 났다. 배열의 시작 주소가 어디에 놓이느냐에 따라 두 칸이 같은 라인에 걸리기도 하고 안 걸리기도 한다. JVM은 객체를 기본 8바이트 경계에 놓으니, 64바이트나 128바이트 라인 기준으로 보면 시작점이 실행마다 같다는 보장이 없다.

그래서 `-XX:ObjectAlignmentInBytes=128`로 모든 객체를 128바이트 경계에서 시작하게 했다. 배열 데이터가 객체 시작에서 몇 바이트 뒤에 있는지도 확인했다.

```text
long[] base offset = 16
long[] index scale = 8
```

이제 0번 칸은 객체 시작에서 16바이트, 간격이 64바이트면 상대 칸은 80바이트, 128바이트면 144바이트 지점에 있다. 64바이트 간격은 같은 128바이트 라인 안이고, 128바이트 간격부터는 다른 128바이트 라인이다. 다시 9번씩 돌렸다.

```text
gap=8B:   522 529 534 536 537 548 555 555 570
gap=64B:  251 253 254 255 255 255 283 299 311
gap=128B: 251 252 255 256 256 257 260 267 274
gap=256B: 252 252 252 253 253 254 255 259 269
```

![두 스레드가 각자 카운터를 1억 번 쓰는 데 걸린 시간의 중앙값. 객체를 128바이트에 정렬했을 때 간격 8바이트는 537ms, 64바이트는 255ms, 128바이트는 256ms, 256바이트는 253ms다. @Contended는 기본 설정에서 477ms, RestrictContended를 해제하면 162ms다.](./false-sharing-measured.svg)

간격 8바이트는 중앙값 537ms, 64바이트 이상은 253~256ms다. 같은 라인에 있으면 2배 넘게 느리다. 여기까지는 예상대로다.

예상과 다른 건 64바이트다. OS는 라인이 128바이트라고 했으니, 같은 128바이트 라인 안에 있는 64바이트 간격도 느려야 한다. 그런데 128바이트, 256바이트와 차이가 없다. 이 실험으로 말할 수 있는 건 "이 노트북에서 이 코드는 64바이트만 떼어도 충돌이 사라졌다"까지다. 코어끼리 라인을 주고받는 단위가 `hw.cachelinesize`와 다른 건지, 다른 이유가 있는지는 이 출력만으로는 알 수 없어서 남겨 둔다.

### 막는 법: @Contended

손으로 패딩용 필드를 채워 넣을 수도 있지만, JDK에는 그 일을 대신하는 애노테이션이 있다. 필드 두 개짜리 클래스에서 두 번째 필드에 `@Contended`를 붙였다.

```java
import jdk.internal.vm.annotation.Contended;

static class Counters {
    volatile long a;
    @Contended volatile long b;
}
```

스레드 하나는 `a`만, 다른 하나는 `b`만 1억 번 증가시킨다. JDK 내부 패키지라서 컴파일할 때 `--add-exports java.base/jdk.internal.vm.annotation=ALL-UNNAMED`가 필요하다. 이번에는 객체 정렬을 따로 맞추지 않았다.

```text
[기본]                   163 164 225 471 477 489 505 507 509
[-XX:-RestrictContended] 160 160 161 162 162 163 163 164 165
```

기본 설정에서는 9번 중 2번만 빨랐고 중앙값은 477ms다. 3편에서 본 대로 `RestrictContended=true`가 기본이라, JDK 밖의 클래스에 붙인 `@Contended`는 무시된다. 그러면 `a`와 `b`가 바로 붙어 있고, 빨랐던 2번은 두 필드 사이에 우연히 라인 경계가 걸린 경우로 보인다. `-XX:-RestrictContended`로 제한을 풀면 9번 모두 160~165ms다. 패딩 폭의 기준은 `ContendedPaddingWidth`(기본 128바이트)다. 위에서 64바이트로도 충분했으니 이 노트북에서는 넉넉한 값이다.

JDK도 이 애노테이션을 직접 쓴다. 3편 CAS 키워드에서 경합이 심할 때 `AtomicInteger` 대신 쓰라고 한 `LongAdder`가 그 예다. 셀 클래스를 `javap -v`로 열면 이렇게 나온다.

```text
$ javap -v 'java.util.concurrent.atomic.Striped64$Cell'
...
RuntimeVisibleAnnotations:
  0: #68()
    jdk.internal.vm.annotation.Contended
```

`LongAdder`는 값을 셀 여러 개에 나눠 쌓고, 셀마다 `@Contended`가 붙어 있다. 스레드들이 서로 다른 셀을 쓸 때 같은 라인을 두고 다투지 않게 하려는 장치다.

정리하면, 면접에서 "어떻게 막아요?"에는 세 가지를 순서대로 답할 수 있다. 쓰기가 몰리는 변수를 다른 라인으로 떼어 놓는다(패딩 또는 `@Contended`). JDK 밖에서 `@Contended`를 쓰려면 `-XX:-RestrictContended`가 필요하다. 그리고 효과는 측정으로 확인한다. 이번 측정에서 같은 라인에 있을 때와 떼어 놓았을 때의 차이는 537ms와 255ms였다. 패딩은 메모리를 더 쓰니 쓰기가 많은 변수에만 붙인다.

꼬리질문: "그럼 64바이트로 충분한 기계에서 128바이트를 띄우는 건 낭비 아니에요?" 이 측정에서는 그렇다. 다만 JVM 기본값은 어느 기계에서 돌지 모르고 정해야 하는 값이다.

## ALU는 어떤 연산을 하는가

30초 답은 이렇다. **ALU는 산술(덧셈, 뺄셈, 곱셈), 논리(AND, OR, XOR, NOT), 시프트, 비교 연산을 하는 CPU 내부 연산 장치입니다.**

이 답에서 꼬리질문은 "자바 코드의 어디가 ALU로 가는데요?"다. 네 종류를 한 번씩 쓰는 메서드를 만들었다.

```java
public class Alu {
    static int mix(int a, int b) {
        int sum = a + b;           // 산술
        int masked = sum & 0xFF;   // 논리
        int shifted = masked << 2; // 시프트
        if (shifted > b) {         // 비교
            return shifted;
        }
        return b;
    }
}
```

`javap -c`로 본 바이트코드다.

```text
   2: iadd
   ...
   8: iand
   ...
  12: ishl
   ...
  18: if_icmple     24
```

산술은 `iadd`, 논리는 `iand`, 시프트는 `ishl`, 비교는 `if_icmple`이 됐다. 하지만 이건 아직 JVM의 명령이다. CPU의 ALU가 실제로 받는 건 JIT이 만든 기계어다.

`mix`를 100만 번 호출해서 C2가 컴파일하게 하고, `-XX:+UnlockDiagnosticVMOptions -XX:CompileCommand=print,Alu::mix`로 컴파일 결과를 출력했다. 디스어셈블러 라이브러리(hsdis)가 없어서 기계어는 16진수로만 찍혔다.

```text
[warning][os] Loading hsdis library failed
...
  # parm0:    c_rarg1   = int
  # parm1:    c_rarg2   = int
  0x0000000118827000: 1f20 03d5 | ff83 00d1 | fd7b 01a9 | c802 0018 | 8923 40b9 | 1f01 09eb | c101 0054 | 2b00 020b
  0x0000000118827020: 6a1d 1e53 | 5f01 026b | 40c1 821a | fd7b 41a9 | ff83 0091
```

이 16진수를 macOS에 있는 `llvm-objdump`로 풀었다. 4바이트씩 `.inst`로 어셈블리 파일에 넣고, 오브젝트 파일로 만든 뒤 역어셈블했다.

```text
  1c:  add   w11, w1, w2
  20:  ubfiz w10, w11, #2, #8
  24:  cmp   w10, w2
  28:  csel  w0, w10, w2, gt
```

인자 `a`와 `b`는 출력의 주석대로 `w1`과 `w2` 레지스터에 들어 있다. 그 앞의 명령 몇 개는 JIT이 메서드 입구에 넣은 검사다. 출력에서 분기 대상이 `method_entry_barrier`라는 주석이 붙은 스텁으로 이어진다.

| 자바 | 바이트코드 | arm64 기계어 | ALU 연산 |
| --- | --- | --- | --- |
| `a + b` | `iadd` | `add w11, w1, w2` | 산술 |
| `& 0xFF`, `<< 2` | `iand`, `ishl` | `ubfiz w10, w11, #2, #8` | 논리와 시프트 |
| `shifted > b` | `if_icmple` | `cmp w10, w2` | 비교 |
| `if`의 두 갈래 | `ireturn` 두 개 | `csel w0, w10, w2, gt` | 비교 결과로 값 고르기 |

두 군데가 바이트코드와 다르다.

하나는 `ubfiz`다. 하위 8비트를 떼어 내서 2비트 왼쪽에 놓는 명령이라, `& 0xFF`와 `<< 2`를 명령 하나로 끝냈다.

다른 하나는 `if`가 분기 명령이 아니라 `csel`이 된 점이다. `cmp`로 비교한 결과에 따라 `w10`과 `w2` 중 하나를 반환 레지스터 `w0`에 넣는다. 점프가 없으니 3편에서 본 분기 예측이 틀릴 일도 없다. C2가 언제 분기 대신 `csel`을 고르는지는 이 메서드 하나로는 알 수 없다.

`ubfiz`와 `csel`의 의미는 Arm 명령어 정의를 기준으로 내가 풀어 쓴 것이고, 역어셈블도 hsdis 대신 내가 직접 한 것이다. 같은 실험을 하려면 hsdis를 설치하고 `PrintAssembly`로 보는 편이 확실하다.

꼬리질문: "CAS는 ALU랑 무슨 상관이에요?" compare-and-swap의 compare가 비교 연산이다. 다만 메모리의 값을 원자적으로 비교하고 바꾸는 명령이라 ALU만으로 끝나는 일은 아니다. 이번 실험은 거기까지 확인하지 않았다.

## blocking I/O는 왜 blocking이 되는가

30초 답이다. **`read()` 시스템 콜을 한 스레드는 데이터가 올 때까지 커널이 대기 큐에 넣어 재우고(sleep), 데이터가 도착하면 깨우기 때문입니다.**

3편은 이 답 뒤에 꼬리질문을 하나 남겼다. "스레드 덤프에서 소켓 read 중인 스레드가 RUNNABLE로 보이는 이유는요?" 재운다면서 왜 RUNNABLE일까? 직접 재워 봤다.

```java
public class BlockingRead {
    public static void main(String[] args) throws Exception {
        try (ServerSocket server = new ServerSocket(0)) {
            Thread reader = new Thread(() -> {
                try (Socket socket = new Socket("localhost", server.getLocalPort())) {
                    InputStream in = socket.getInputStream();
                    long start = System.nanoTime();
                    int b = in.read();                       // 데이터가 올 때까지 여기서 멈춘다
                    System.out.printf("read() 반환: %d, %d ms 기다림%n",
                            b, (System.nanoTime() - start) / 1_000_000);
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            }, "blocking-reader");
            reader.start();

            try (Socket accepted = server.accept()) {
                Thread.sleep(10_000);                        // 10초 동안 아무것도 보내지 않는다
                System.out.println("Thread.getState() = " + reader.getState());
                OutputStream out = accepted.getOutputStream();
                out.write(42);
                out.flush();
                reader.join();
            }
        }
    }
}
```

서버는 연결을 받고 10초 동안 아무것도 보내지 않는다. 그동안 `blocking-reader` 스레드는 `read()`에서 기다린다. 프로그램 출력은 이렇다.

```text
Thread.getState() = RUNNABLE
read() 반환: 42, 10012 ms 기다림
```

10초를 기다리는 동안 JVM은 이 스레드를 RUNNABLE이라고 했다. 실행 4초쯤 `jstack`을 떴다.

```text
"blocking-reader" #25 [29443] prio=5 os_prio=31 cpu=4.31ms elapsed=4.21s ... runnable
   java.lang.Thread.State: RUNNABLE
	at sun.nio.ch.SocketDispatcher.read0(java.base@25.0.4.1/Native Method)
	at sun.nio.ch.SocketDispatcher.read(java.base@25.0.4.1/SocketDispatcher.java:48)
	at sun.nio.ch.NioSocketImpl.tryRead(java.base@25.0.4.1/NioSocketImpl.java:255)
	at sun.nio.ch.NioSocketImpl.implRead(java.base@25.0.4.1/NioSocketImpl.java:305)
	...
	at BlockingRead.lambda$main$0(BlockingRead.java:13)
```

스택 맨 위는 네이티브 메서드 `read0`이다. 여기서 커널의 `read`로 들어간다. 같은 순간 OS는 이 프로세스의 스레드를 어떻게 볼까? macOS의 `ps -M`으로 스레드별 상태를 세었다.

```text
$ ps -M -p <pid>   # %CPU와 STAT 칼럼만 세면
  22 0.0 S
```

22개 스레드 모두 CPU 0.0%, 상태 `S`(sleep)다. `blocking-reader`도 그중 하나다.

CPU를 정말 안 쓰는지는 같은 스레드의 누적 CPU 시간으로 확인했다. 프로그램을 다시 실행해 `jstack`을 5초 간격으로 두 번 떴다.

```text
cpu=4.32ms elapsed=2.22s
cpu=4.32ms elapsed=7.32s
```

5초가 흐르는 동안 이 스레드의 CPU 시간은 4.32ms에서 출력 단위(0.01ms)로도 늘지 않았다.

![데이터를 10초 뒤에 보내는 소켓에서 read()를 호출한 스레드. JVM은 RUNNABLE로 보고, OS는 S 상태에 %CPU 0.0으로 본다. 누적 CPU 시간은 2.22초와 7.32초에 모두 4.32ms이고, 10초에 데이터가 도착하자 read()가 10012ms 만에 반환된다.](./blocking-read-views.svg)

JVM과 OS가 서로 다른 말을 하는 이유는 `Thread.State`의 문서에 있다. JDK 소스의 `RUNNABLE` 주석은 이렇다.

```text
Thread state for a runnable thread.  A thread in the runnable
state is executing in the Java virtual machine but it may
be waiting for other resources from the operating system
such as processor.
```

JVM의 RUNNABLE은 "JVM 안에서는 막힌 데가 없다"는 뜻이다. 락을 기다리면 BLOCKED, `wait()`나 `park()`면 WAITING인데, 커널 안에서 자는 건 JVM이 따로 구분하지 않는다. 그래서 스레드 덤프에서 RUNNABLE을 보고 CPU를 쓰는 중이라고 판단하면 안 된다. 스택 맨 위가 `read0` 같은 네이티브 I/O인지 같이 본다.

### 왜 커널 read까지 내려가나

`read()`가 커널에서 자게 된 경로는 JDK 25의 `NioSocketImpl` 소스에서 보인다. 읽기 전에 소켓 모드를 정한다.

```java
private void configureNonBlockingIfNeeded(FileDescriptor fd, boolean timed)
    throws IOException
{
    if (!nonBlocking
        && (timed || Thread.currentThread().isVirtual())) {
        IOUtil.configureBlocking(fd, false);
        nonBlocking = true;
    }
}
```

타임아웃이 없고 플랫폼 스레드라면 소켓을 blocking 모드 그대로 둔다. 그 상태로 `tryRead`가 `read0`을 부르면 커널은 데이터가 올 때까지 스레드를 재운다. 위의 스택 트레이스가 정확히 이 경로(`implRead`, `tryRead`, `read0`)였다.

반대로 타임아웃을 걸었거나 가상 스레드라면 소켓을 non-blocking으로 바꾼다. 그러면 `read`는 데이터가 없을 때 바로 돌아오고, `implRead`는 `park(fd, Net.POLLIN)`으로 기다린다. 2편에서 가상 스레드가 블로킹 I/O를 만나면 캐리어에서 내려온다고 했는데, 그 출발점이 이 분기다. 커널에서 자는 플랫폼 스레드를 만들지 않으니 캐리어를 다른 가상 스레드에 넘길 수 있다.

### 자는 동안 잡혀 있는 것

CPU는 0이지만 공짜는 아니다. 자는 스레드도 스택 메모리를 그대로 잡고 있다. 이 JVM의 `ThreadStackSize`는 2048(KB)이다. 연결마다 플랫폼 스레드 하나를 두는 서버에서 1만 개가 동시에 `read()`로 자고 있다면, 스택 예약만으로 그 수에 비례하는 메모리를 잡는다. 3편 Blocking I/O에서 "I/O 대기가 많은 서버는 스레드를 코어 수보다 훨씬 많이 둔다"고 한 대목의 비용이 이것이다. `vmstat`의 `b`와 `wa`, 스레드 덤프의 RUNNABLE인데 `read0`에 머문 스레드로 이 상태를 찾는다.

꼬리질문: "그럼 스레드 덤프만 보고 CPU를 먹는 스레드는 어떻게 골라요?" 이번 실험에서는 `jstack`의 `cpu=`를 시간 간격을 두고 두 번 떠서 비교했다. 늘지 않으면 자고 있는 것이다.

---

세 질문에서 각각 남은 것이 있다. 128바이트라는 라인 크기와 64바이트로 충분했던 측정 사이의 차이, C2가 `csel`을 고르는 조건, 그리고 이번 blocking 실험을 macOS가 아니라 Linux에서 돌렸을 때 `ps`와 `vmstat`에 어떻게 찍히는지다.

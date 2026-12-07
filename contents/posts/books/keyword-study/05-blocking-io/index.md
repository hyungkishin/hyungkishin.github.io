---
title: "키워드 학습 5편: blocking I/O는 왜 blocking이 될까"
description: "소켓 read()에서 10초를 기다린 스레드의 커널 스택을 Linux에서 열었더니 sk_wait_data에서 자고 있었다. 2,000개를 재워도 vmstat의 b는 0이었다. 누가 재우고 누가 깨우는지, 그 대가가 얼마인지 strace와 /proc으로 따라간 노트."
date: 2026-12-08
update: 2026-12-08
tags:
  - 독서
  - Linux
  - 가상 스레드
  - 동시성
---

[4편](/books/keyword-study/04-deep-dive/)은 질문 하나를 남기고 끝났다. 소켓 `read()`에서 10초를 기다린 스레드를 macOS에서는 `ps`로 `S` 상태라고만 봤다. Linux에서 돌리면 어디까지 보일까?

결론부터 쓰면 이렇다. blocking은 CPU가 멈추는 게 아니다. 커널이 그 스레드 하나를 소켓의 대기 큐에 걸어 두고 `TASK_INTERRUPTIBLE`로 재우는 것이다. CPU는 그동안 다른 스레드를 돌린다. 재우기로 정한 건 JVM이 아니라 `O_NONBLOCK`이 꺼진 파일 디스크립터(fd)에 대한 `read(2)`의 정의다.

이번에는 Linux에서 같은 코드를 돌렸다. 환경은 M4 Pro 노트북의 Docker Desktop이 띄운 Linux VM(커널 7.0.12-linuxkit, aarch64, CPU 12개)과 그 위의 Temurin 25.0.5.1 컨테이너다. 이 편의 출력은 모두 이 환경에서 나왔다.

## read() 한 번을 커널까지 따라가면

### 10초 동안 이 스레드는 어디에 있었을까?

코드는 4편의 `BlockingRead` 그대로다. 서버는 연결을 받고 10초 동안 아무것도 보내지 않는다. `blocking-reader` 스레드는 그동안 `in.read()`에서 기다린다.

```java
int b = in.read();   // 데이터가 올 때까지 여기서 멈춘다
```

3초쯤 지나서 `jstack`으로 이 스레드의 OS 스레드 번호를 찾았다. JDK 25의 `jstack`은 이름 옆 대괄호에 그 번호를 찍는다.

```text
"blocking-reader" #25 [70] prio=5 os_prio=0 cpu=4.94ms elapsed=3.15s ... nid=70 runnable
   java.lang.Thread.State: RUNNABLE
	at sun.nio.ch.SocketDispatcher.read0(java.base@25.0.5.1/Native Method)
	at sun.nio.ch.SocketDispatcher.read(java.base@25.0.5.1/SocketDispatcher.java:48)
	at sun.nio.ch.NioSocketImpl.tryRead(java.base@25.0.5.1/NioSocketImpl.java:255)
	at sun.nio.ch.NioSocketImpl.implRead(java.base@25.0.5.1/NioSocketImpl.java:305)
```

JVM은 macOS에서처럼 RUNNABLE이라고 한다. 같은 순간 커널은 70번 스레드를 어떻게 보고 있을까? Linux는 `/proc/<pid>/task/<tid>/` 아래에 스레드마다 파일을 둔다.

```text
$ grep -E '^(State|voluntary)' /proc/48/task/70/status
State:	S (sleeping)
voluntary_ctxt_switches:	10

$ cat /proc/48/task/70/wchan
wait_woken
```

`S`다. `wchan`은 스레드가 잠든 커널 함수 이름이고, 여기서는 `wait_woken`이다. 같은 디렉터리의 `stack`을 열면 거기까지 내려온 커널 호출 스택이 나온다. 컨테이너에 `SYS_ADMIN` 권한을 줘서 읽었다.

```text
$ cat /proc/48/task/70/stack
[<0>] wait_woken+0xa8/0xd0
[<0>] sk_wait_data+0x1a0/0x1c0
[<0>] tcp_recvmsg_locked+0x1dc/0x998
[<0>] tcp_recvmsg+0x84/0x1d8
[<0>] inet6_recvmsg+0x4c/0x138
[<0>] sock_recvmsg+0x70/0xc8
[<0>] sock_read_iter+0x98/0x108
[<0>] vfs_read+0x318/0x358
[<0>] ksys_read+0xec/0x110
[<0>] __arm64_sys_read+0x20/0x38
[<0>] invoke_syscall.constprop.0+0x50/0xc8
[<0>] do_el0_svc+0x44/0xd8
[<0>] el0_svc+0x20/0x80
```

아래에서 위로 읽는다. `el0_svc`는 arm64에서 사용자 모드(EL0)가 `svc` 명령으로 커널에 들어온 자리다. 시스템 콜 번호로 `read`를 찾아 `ksys_read`, `vfs_read`로 간다. fd가 소켓이라 `sock_read_iter`에서 네트워크 쪽으로 갈라지고, TCP의 `tcp_recvmsg`가 받은 데이터를 찾는다. 없으니 `sk_wait_data`로 들어가 `wait_woken`에서 멈췄다. 자바의 `read0` 한 줄이 커널에서는 이 열세 줄이다.

### 누가 재웠을까?

`sk_wait_data`는 Linux 소스의 `net/core/sock.c`에 있다.

```c
int sk_wait_data(struct sock *sk, long *timeo, const struct sk_buff *skb)
{
	DEFINE_WAIT_FUNC(wait, woken_wake_function);
	int rc;

	add_wait_queue(sk_sleep(sk), &wait);
	sk_set_bit(SOCKWQ_ASYNC_WAITDATA, sk);
	rc = sk_wait_event(sk, timeo, skb_peek_tail(&sk->sk_receive_queue) != skb, &wait);
	...
}
```

`add_wait_queue`가 이 스레드를 소켓의 대기 큐에 건다. 그다음 `sk_wait_event`가 조건을 본다. 수신 큐(`sk_receive_queue`)의 마지막 패킷이 아까 본 것과 같으면 새 데이터가 없다는 뜻이다. 이 매크로는 `include/net/sock.h`에 있다.

```c
#define sk_wait_event(__sk, __timeo, __condition, __wait)		\
	({	int __rc, __dis = __sk->sk_disconnects;			\
		release_sock(__sk);					\
		__rc = __condition;					\
		if (!__rc) {						\
			*(__timeo) = wait_woken(__wait,			\
						TASK_INTERRUPTIBLE,	\
						*(__timeo));		\
		}							\
		...
```

조건이 거짓이면 `wait_woken(..., TASK_INTERRUPTIBLE, ...)`을 부른다. `wait_woken`은 현재 스레드의 상태를 `TASK_INTERRUPTIBLE`로 바꾸고 `schedule_timeout`으로 스케줄러에 CPU를 돌려준다. 타임아웃을 걸지 않은 소켓이라 기한 없이 잔다. 스케줄러는 실행 큐에서 다른 스레드를 골라 이 코어에 올린다. `/proc`의 `S`가 이 `TASK_INTERRUPTIBLE`이다.

blocking이라는 말이 가리키는 건 결국 이 `if (!__rc)` 한 줄이다. 데이터가 있으면 그대로 복사하고 돌아가고, 없으면 잔다.

### 누가 깨울까?

깨우는 쪽은 같은 파일의 `sock_def_readable`이다. TCP가 세그먼트를 수신 큐에 붙인 뒤 `sk->sk_data_ready(sk)`를 부르는데, 일반 소켓에서는 이 함수 포인터가 `sock_def_readable`이다.

```c
void sock_def_readable(struct sock *sk)
{
	...
	if (skwq_has_sleeper(wq))
		wake_up_interruptible_sync_poll(&wq->wait, EPOLLIN | EPOLLPRI |
						EPOLLRDNORM | EPOLLRDBAND);
	...
}
```

대기 큐에 자는 스레드가 있으면 깨운다. 깨어난 스레드는 바로 달리는 게 아니라 실행 큐로 들어간다(runnable). 스케줄러가 CPU를 주면 `wait_woken`에서 돌아와 조건을 다시 보고, 이번에는 데이터가 있으니 `tcp_recvmsg`가 커널 버퍼의 바이트를 사용자 버퍼로 복사한다. 그리고 `read()`가 반환된다.

실제 NIC라면 이 앞에 장치가 있다. 패킷이 도착하면 NIC가 인터럽트를 걸고, 커널은 softirq(NAPI)에서 패킷을 꺼내 IP와 TCP 처리를 거쳐 수신 큐에 붙인다. 이 실험은 같은 컨테이너 안의 루프백이라서 장치 인터럽트 없이 서버 스레드의 `write()`가 수신 경로를 탔다. 깨우는 함수는 같다.

같은 스레드에 `strace`를 붙여 두고 10초를 기다렸다.

```text
$ strace -tt -T -e trace=read -p 143
strace: Process 143 attached
23:21:44.873384 read(7, "*", 1)         = 1 <6.849740>
```

`strace`가 붙은 뒤로 `read(7, ...)` 한 번이 6.85초 걸렸다. 서버가 보낸 42(`*`) 한 바이트를 받고 1을 돌려줬다.

![스레드가 read()로 커널에 들어가 tcp_recvmsg에서 수신 큐를 본다. 데이터가 없어 sk_wait_data가 스레드를 소켓 대기 큐에 걸고 TASK_INTERRUPTIBLE로 재운다. 스케줄러는 CPU를 다른 스레드에 준다. NIC 인터럽트와 softirq가 패킷을 수신 큐에 붙이면 sock_def_readable이 스레드를 깨워 실행 큐로 옮긴다. CPU를 다시 받은 스레드가 데이터를 사용자 버퍼로 복사하고 read()가 1을 반환한다.](./read-sleep-wake.svg)

### 자는 동안 CPU는 놀았을까?

이 스레드가 CPU를 얼마나 썼는지는 `schedstat`에 나노초로 쌓인다. 첫 칸이 CPU에서 실행한 시간, 둘째가 실행 큐에서 기다린 시간, 셋째가 CPU를 받은 횟수다.

```text
$ cat /proc/48/task/70/schedstat
4938375 0 10
```

스레드를 만들고 소켓을 연결하는 데 4.9ms를 썼고, 그 뒤로는 거의 늘지 않았다. 같은 시각 `vmstat`의 `id`는 100이었다. 이 VM에서는 돌릴 다른 스레드가 없어서 CPU가 쉬었을 뿐이다. 바쁜 서버라면 그 시간에 다른 요청의 스레드가 돈다.

그러니까 blocking에서 멈춘 건 CPU가 아니라 이 스레드의 진행이다. 스레드는 `read()`가 돌아오기 전까지 다음 줄로 갈 수 없다. CPU는 그 스레드를 기다려 주지 않는다.

### 그런데 jstack은 왜 RUNNABLE이라고 할까?

4편에서 JDK 소스로 확인한 그대로다. `Thread.State.RUNNABLE`의 주석은 "JVM 안에서 실행 중이지만 OS의 다른 자원을 기다리고 있을 수 있다"고 한다. JVM은 락을 기다리면 BLOCKED, `park()`나 `wait()`면 WAITING으로 바꾸지만, 네이티브 메서드 `read0` 안에서 커널이 재운 건 모른다.

같은 질문을 세 곳에 해 보면 답이 이렇게 갈린다.

| 어디서 봤나 | 플랫폼 스레드 | 가상 스레드 |
| --- | --- | --- |
| `Thread.getState()` | `RUNNABLE` | `WAITING` |
| `jstack` 스택 맨 위 | `SocketDispatcher.read0` (Native) | 보이지 않음 (`jcmd Thread.dump_to_file`로 본다) |
| `/proc/.../status` | `S (sleeping)`, `wchan`은 `wait_woken` | 기다리는 OS 스레드가 없음 |

가상 스레드 칸은 뒤에서 다시 본다. 같은 `in.read()`인데 가상 스레드로 돌리면 `Thread.getState()`가 WAITING을 찍었다.

## 누가 막기로 정했을까?

### JVM이 막은 걸까?

아니다. fd에 `O_NONBLOCK`이 붙어 있느냐가 정한다. `read(2)` 매뉴얼의 오류 항목에 이렇게 있다.

```text
EAGAIN or EWOULDBLOCK
       The file descriptor fd refers to a socket and has been
       marked nonblocking (O_NONBLOCK), and the read would block.
```

플래그가 없으면 "read would block" 상황에서 정말로 block한다. 이 문장을 확인하려고 `SocketChannel`을 non-blocking으로 바꾸고 데이터 없는 소켓을 1초 간격으로 세 번 읽었다.

```java
client.configureBlocking(false);              // fd에 O_NONBLOCK을 건다
int n = client.read(buf);                     // 데이터가 없어도 바로 돌아온다
```

```text
read() = 0, 208 us
read() = 0, 586 us
read() = 0, 903 us
```

`strace`로 보면 `configureBlocking(false)`가 `fcntl`이었고, `read`는 6마이크로초 만에 `EAGAIN`을 돌려줬다.

```text
fcntl(6, F_SETFL, O_RDWR|O_NONBLOCK) = 0 <0.000003>
read(6, 0xffff783697a0, 1) = -1 EAGAIN (Resource temporarily unavailable) <0.000006>
```

자바는 `EAGAIN`을 0바이트로 바꿔 돌려준다. 같은 커널, 같은 소켓 종류, 같은 `read` 시스템 콜이다. 달라진 건 fd 플래그 하나다.

4편에서 본 `NioSocketImpl`은 타임아웃이 없는 플랫폼 스레드일 때 이 플래그를 켜지 않는다. 그래서 `Socket.getInputStream().read()`는 blocking fd에 `read`를 부르고, 위의 커널 스택이 나왔다.

### 그럼 왜 기본이 blocking일까?

non-blocking `read`가 0을 돌려주면 다음 질문이 생긴다. 그럼 언제 다시 읽을까? 1초마다 다시 부르면 위 출력처럼 기다리는 내내 시스템 콜을 낭비한다. 제대로 하려면 "읽을 수 있게 되면 알려 달라"고 커널에 등록하고, 알림이 오면 어느 연결의 어느 단계였는지 꺼내서 이어 가야 한다. 연결마다 상태를 손으로 들고 다니는 코드가 된다.

blocking `read`는 이 일을 커널이 대신한다. 어디까지 읽었는지는 스레드의 스택에 그대로 있고, 코드는 위에서 아래로 읽힌다.

```java
String request = readLine(in);     // 요청을 다 받을 때까지 잔다
Row row = db.query(request);       // DB 응답이 올 때까지 잔다
write(out, render(row));
```

대가는 기다리는 연결 하나에 스레드 하나다. 연결이 1만 개면 자는 스레드도 1만 개다. 그 값이 얼마인지 쟀다.

## 기다리는 스레드 하나는 얼마일까?

### 자는 스레드 2,000개는 메모리를 얼마나 잡을까?

먼저 스레드 스택 크기의 기본값이다. 3편에서 Linux x64 값은 확인하지 못했다고 남겨 뒀다. `-XX:+PrintFlagsFinal`로 출력한 값은 이렇다.

| 플랫폼 | `ThreadStackSize` (KB) | 어디서 확인했나 |
| --- | --- | --- |
| macOS aarch64 | 2048 | 4편, 노트북의 Temurin 25.0.4.1 |
| Linux aarch64 | 2040 | 이번 컨테이너 |
| Linux x64 | 1024 | `--platform linux/amd64` 컨테이너 |

이 값은 스레드 하나가 예약하는 가상 주소 공간이다. 실제로 물리 메모리를 얼마나 쓰는지는 따로 봐야 한다. 서버가 아무것도 보내지 않는 소켓 2,000개를 만들고, 스레드 2,000개가 각자 `read()`에서 자게 했다. `-XX:NativeMemoryTracking=summary`를 켜고 `jcmd <pid> VM.native_memory summary`로 스레드 항목을 읽었다.

```text
-                    Thread (reserved=4144801KB, committed=147381KB)
                            (threads #2028)
                            (stack: reserved=4137120KB, committed=139700KB, peak=139700KB)
```

스택 예약은 약 3.9GB인데 실제로 커밋된 건 136MB다. 스레드 하나에 약 70KB다. 자는 스레드는 스택을 깊이 쓰지 않으니 예약한 2MB를 다 채우지 않는다. 프로세스의 `VmRSS`는 422,784KB였다.

같은 2,000개 대기를 가상 스레드로 돌리면 이렇다.

| 항목 | 플랫폼 스레드 2,000개 | 가상 스레드 2,000개 |
| --- | --- | --- |
| `/proc/<pid>/status`의 `Threads` | 2028 | 34 |
| 스택 예약 (NMT) | 4,137,120KB | 69,360KB |
| 스택 커밋 (NMT) | 139,700KB | 2,664KB |
| `VmRSS` | 422,784KB | 135,636KB |
| `wchan`이 `wait_woken`인 스레드 | 2000 | 0 |

가상 스레드의 스택 프레임은 힙에 객체로 옮겨지니 NMT의 Thread 항목에는 잡히지 않는다. RSS 차이 약 280MB가 그 부분까지 포함한 비교다. 가상 스레드 쪽에서 커널에 잠든 소켓 대기는 0개였고, `do_epoll_wait`에서 자는 스레드가 하나 있었다. 그 하나는 뒤에서 다시 나온다.

### 재우고 깨우는 데는 얼마나 걸릴까?

스레드가 자고 깨는 데는 컨텍스트 스위치가 붙는다. 두 프로세스가 파이프로 1바이트를 20만 번 주고받는 C 프로그램으로 쟀다. 한 번 왕복하면 양쪽이 `read()`에서 한 번씩 자고 깨어난다.

```c
for (int i = 0; i < rounds; i++) { write(ab[1], &c, 1); read(ba[0], &c, 1); }
```

```text
$ taskset -c 0 ./pingpong
round trips: 200000, 1180 ns per round trip, 590 ns per switch
$ ./pingpong
round trips: 200000, 17378 ns per round trip, 8689 ns per switch
```

같은 CPU에 묶으면 한 번 넘어가는 데 590ns, 묶지 않아서 두 CPU를 오가면 8.7µs였다. 이 값에는 `read`와 `write` 시스템 콜 비용도 섞여 있다. 두 CPU 쪽은 쉬던 CPU를 깨우는 시간까지 들어가서 VM에서는 크게 나온 것으로 보인다. 그리고 3편에서 적었듯이 이 직접 비용보다 전환 뒤 식은 캐시를 다시 채우는 간접 비용이 크다. 이 측정은 간접 비용을 따로 떼어 내지 않았다. 내 서버에서는 `perf bench sched pipe`나 같은 방식의 핑퐁으로 재 보면 된다.

### 톰캣 스레드 200개면 몇 개까지 동시에 기다릴 수 있을까?

200개다. 톰캣 문서의 `maxThreads` 설명은 "동시에 처리할 수 있는 요청의 최대 수를 정하고, 지정하지 않으면 200"이다. 요청 하나가 DB 응답을 blocking `read`로 기다리는 동안 그 요청의 스레드는 위의 `wait_woken`에 있다. 201번째 요청은 CPU가 놀고 있어도 스레드가 날 때까지 기다린다.

톰캣을 띄우는 대신 같은 모양을 작게 만들었다. 스레드 200개짜리 풀에 요청 400개를 한꺼번에 넣는다. 요청 하나는 백엔드 소켓에 한 바이트를 보내고, 1초 뒤에 오는 응답을 blocking `read`로 기다린다. 요청마다 끝난 시각을 500ms 단위로 묶었다.

```text
platform 400 requests
  1000~1499 ms에 끝난 요청: 200
  2000~2499 ms에 끝난 요청: 200
platform 1000 requests
  1000~1499 ms에 끝난 요청: 200
  2000~2499 ms에 끝난 요청: 200
  3000~3499 ms에 끝난 요청: 200
  4000~4499 ms에 끝난 요청: 200
  5000~5499 ms에 끝난 요청: 200
virtual 400 requests
  1000~1499 ms에 끝난 요청: 400
```

200개씩 1초 간격으로 끝난다. [1편](/books/keyword-study/01-performance/)의 "처리량 ≈ 동시 처리 수 ÷ 건당 처리 시간"에 넣으면 200 ÷ 1초 = 초당 200건이 상한이다. 1,000개를 넣으면 마지막 200개는 5초를 기다린다. 이 5초 중 4초는 CPU를 쓰지 않고 앞 요청의 `read()`가 끝나기를 기다린 시간이다. 가상 스레드 실행기로 바꾸면 400개가 모두 1초대에 끝났다.

## 대안은 무엇을 내주고 무엇을 받을까?

### epoll은 무엇을 바꿀까?

`epoll(7)`은 fd 여러 개를 한 번에 지켜보다가 읽거나 쓸 수 있게 된 fd만 알려 주는 API다. 소켓마다 `O_NONBLOCK`을 걸어 두고, 스레드 하나가 `epoll_wait`에서 잔다. 어느 소켓에 데이터가 들어오면 같은 `sock_def_readable`이 이번에는 epoll 쪽을 깨운다. 깨어난 스레드는 준비된 소켓만 읽는다. 읽을 게 없으면 `EAGAIN`이 오니 다음 소켓으로 넘어간다.

자는 스레드는 연결 수와 상관없이 이벤트 루프 수만큼만 있다. Java NIO의 `Selector`가 Linux에서 epoll을 쓰고, Netty의 이벤트 루프가 그 위에 있다.

![왼쪽은 blocking 스레드 풀이다. 연결 네 개마다 스레드가 하나씩 read()에서 잠들어 있고, 데이터가 온 연결의 스레드만 깨어난다. 오른쪽은 epoll 이벤트 루프다. 연결 네 개가 O_NONBLOCK으로 epoll 인스턴스에 등록돼 있고, 스레드 하나가 epoll_wait에서 잔다. 데이터가 온 연결 하나가 준비 목록에 오르면 이벤트 루프 스레드가 깨어나 그 연결만 읽고 다시 epoll_wait로 돌아간다.](./pool-vs-epoll.svg)

대신 앞에서 본 "어디까지 읽었는지"를 스택이 아니라 코드가 들고 다녀야 한다. 콜백이나 리액티브 연산자로 쓰는 이유다. 그리고 이벤트 루프 스레드에서 blocking 호출을 하나라도 하면, 그 루프가 맡은 모든 연결이 같이 멈춘다. 스레드 풀에서는 한 요청만 멈추던 일이다.

### 가상 스레드는 어떻게 두 쪽을 다 가질까?

코드는 blocking으로 쓰고, 커널 대기는 epoll로 한다. 같은 `BlockingRead`를 가상 스레드로 돌리면서 처음부터 `strace -f`를 붙였다. 줄 앞의 숫자가 OS 스레드 번호다.

```text
225  23:21:54.936839 fcntl(7, F_SETFL, O_RDWR|O_NONBLOCK) = 0
225  23:21:54.952162 read(7, 0xffff180252b0, 1) = -1 EAGAIN (Resource temporarily unavailable)
225  23:21:54.952398 epoll_ctl(16, EPOLL_CTL_ADD, 7, {events=EPOLLIN|EPOLLONESHOT, data=0x7}) = 0
     ... 10초 동안 225번은 다른 일을 할 수 있다 ...
227  23:22:04.940420 <... epoll_pwait resumed>, [{events=EPOLLIN, data=0x10}], 512, -1, NULL, 8) = 1
225  23:22:04.940856 epoll_pwait(16, [{events=EPOLLIN, data=0x7}], 64, 0, NULL, 8) = 1
231  23:22:04.941467 read(7 <unfinished ...>
231  23:22:04.941601 <... read resumed>, "*", 1) = 1
```

순서대로 읽으면 이렇다.

1. 캐리어 225번 위에서 가상 스레드가 소켓 7번을 non-blocking으로 바꾼다. 4편에서 본 `configureNonBlockingIfNeeded`가 가상 스레드일 때 하는 일이다.
2. `read(7)`이 `EAGAIN`으로 바로 돌아온다. 가상 스레드는 소켓 7번을 epoll 16번에 등록하고 park한다. 이때 캐리어에서 내려온다(unmount). 225번 OS 스레드는 커널에서 자지 않는다.
3. 10초 동안 커널에서 자는 건 227번 하나다. `epoll_pwait(8, ..., -1)`로 기한 없이 기다린다.
4. 데이터가 오자 227번이 깨어나 epoll 16번이 준비됐다는 걸 알린다. 225번에 올라간 폴러가 epoll 16번을 타임아웃 0으로 훑어서 소켓 7번을 찾고, 기다리던 가상 스레드를 unpark한다.
5. 가상 스레드는 231번 캐리어에 다시 올라가(mount) `read(7)`을 부르고 1바이트를 받는다. 내려올 때와 다른 OS 스레드다.

epoll이 두 겹인 이유는 JDK 25의 `sun.nio.ch.Poller` 소스에 있다. Linux의 기본 폴러 모드는 `VTHREAD_POLLERS`이고, 읽기 폴러 자체가 가상 스레드다. 폴러는 할 일이 없으면 자기 epoll fd를 마스터 폴러에 등록하고 park한다. 마스터 폴러 하나만 플랫폼 스레드로 커널에서 잔다. 위 표의 가상 스레드 2,000개 실험에서 `do_epoll_wait`에 있던 한 스레드가 이 마스터 폴러다.

![가상 스레드 VT가 캐리어 225에 올라가 read(7)을 부르면 EAGAIN이 돌아온다. VT는 소켓 7을 epoll에 등록하고 park하면서 캐리어에서 내려온다. 비어 있는 캐리어 225에는 다른 가상 스레드가 올라간다. 커널에서 자는 건 epoll_pwait의 마스터 폴러 하나다. 데이터가 도착하면 폴러가 VT를 unpark하고, VT는 캐리어 231에 올라가 read(7)로 1바이트를 받는다.](./virtual-thread-mount.svg)

### 가상 스레드가 캐리어를 못 놓는 경우는?

JEP 444는 두 가지를 적었다. `synchronized` 블록이나 메서드 안에서 blocking하는 경우와, 네이티브 메서드나 외부 함수 안에서 blocking하는 경우다. 이때 가상 스레드는 캐리어에 고정(pinned)되고, 캐리어 OS 스레드가 위의 `wait_woken` 같은 자리에서 같이 잔다. 스케줄러는 고정을 메우려고 캐리어를 늘리지 않는다.

`synchronized` 쪽은 JDK 24의 JEP 491에서 풀렸다. 모니터를 가상 스레드가 캐리어와 따로 들 수 있게 바꿔서, `synchronized` 안에서 blocking해도 캐리어를 놓는다. JDK 25를 쓰는 이 실험 환경도 여기에 해당한다. 남은 고정은 네이티브 코드가 다시 자바 코드를 불러 그 안에서 blocking하는 경우다. `jdk.VirtualThreadPinned` JFR 이벤트로 찾는다. JDK 21에서는 `synchronized`가 여전히 고정을 만든다.

파일 시스템 연산은 고정과 다르다. JEP 444는 많은 파일 시스템 연산이 OS의 한계로 캐리어를 붙잡는다고 하고, 그 동안은 스케줄러가 플랫폼 스레드를 잠시 늘려 메운다고 한다. 이유는 꼬리 질문에서 본다.

세 방식을 나란히 놓았다.

| | blocking + 스레드 풀 | non-blocking + epoll (NIO, Netty) | 가상 스레드 (JDK 21+) |
| --- | --- | --- | --- |
| 코드 모양 | 위에서 아래로 | 콜백, 상태를 코드가 보관 | 위에서 아래로 |
| 기다리는 동안 잡는 것 | OS 스레드와 스택 | 연결별 상태 객체 | 힙의 스택 조각 |
| 커널에서 자는 스레드 | 기다리는 연결 수만큼 | 이벤트 루프 수만큼 | 마스터 폴러 몇 개 |
| 동시 대기 상한 | 풀 크기 (톰캣 기본 200) | fd 한도와 메모리 | fd 한도와 메모리 |
| 이럴 때는 쓰지 않는다 | 동시 대기가 풀 크기를 넘을 때 | 팀이 콜백 코드의 디버깅을 감당하기 어려울 때, 루프 안에 blocking 라이브러리가 섞일 때 | JDK 21에서 `synchronized` 안의 긴 I/O가 많을 때, CPU만 쓰는 작업일 때 |

가상 스레드가 대기를 싸게 만들어도, 1초 걸리는 DB를 0.5초로 만들지는 않는다. 위 실험에서 400개가 1초에 끝난 건 백엔드가 400개를 동시에 받아 줬기 때문이다. 실제 DB 앞에는 커넥션 풀이 있고, 이번에는 그 풀이 줄을 세운다. [송금 연재의 병렬 I/O 편](/backend/transfer-performance/parallel-io/)에서 진행 중인 호출 수를 따로 묶은 이유다.

## 내 서버에서 확인하려면

이번에 쓴 명령을 예상 출력과 함께 정리했다. 모두 Linux에서 쓰는 명령이다.

| 명령 | 이렇게 보이면 소켓 read에서 자는 중 |
| --- | --- |
| `jstack <pid>` | `RUNNABLE`인데 스택 맨 위가 `SocketDispatcher.read0`, 시간을 두고 두 번 떠도 `cpu=`가 그대로 |
| `grep State /proc/<pid>/task/<tid>/status` | `State: S (sleeping)` |
| `cat /proc/<pid>/task/<tid>/wchan` | `wait_woken` (타임아웃을 건 소켓이면 `poll_schedule_timeout`) |
| `strace -tt -T -p <tid>` | `read(7, ` 뒤에서 멈춰 있다가 데이터가 오면 `= 1 <6.849740>`처럼 걸린 시간과 함께 끝남 |
| `vmstat 1` | `b`는 0 그대로. `cs`는 자고 깨는 횟수만큼 오름 |

`jstack`의 대괄호 번호(`[70]`)가 `tid`다. 스레드 전체의 상태를 한 번에 세려면 `/proc/<pid>/task/*/status`를 돌면 된다. 2,000개 실험에서는 이렇게 나왔다.

```text
$ for t in /proc/300/task/*; do awk '/^State/{print $2}' $t/status; done | sort | uniq -c
   2028 S
$ for t in /proc/300/task/*; do cat $t/wchan; echo; done | sort | uniq -c | sort -rn | head -3
   2000 wait_woken
     27 futex_do_wait
      1 inet_csk_accept
```

타임아웃 칸은 `setSoTimeout(30_000)`을 걸고 다시 돌려서 얻었다. 4편의 `NioSocketImpl` 분기대로 소켓이 non-blocking이 되고, 플랫폼 스레드는 `read` 대신 `ppoll`에서 잤다.

```text
ppoll([{fd=7, events=POLLIN}], 1, {tv_sec=26, tv_nsec=784809373}, NULL, 0) = 1 ([{fd=7, revents=POLLIN}], ...) <6.794735>
read(7, "*", 1)         = 1 <0.000049>
```

자는 자리가 `read`에서 `ppoll`로 바뀌었을 뿐 스레드는 여전히 잔다. 플랫폼 스레드에서 타임아웃은 blocking을 없애지 않고, 기다리는 시간에 상한을 건다.

### 스레드 2,000개가 자는데 vmstat의 b는 왜 0이었을까?

3편에서 "blocking 상태는 `vmstat`의 `b`를 본다"고 적었다. 소켓 대기에는 맞지 않았다. 2,000개가 `read()`에서 자는 동안 찍은 `vmstat 1`이다.

```text
procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------
 r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu
 0  0      0 4983368 149364 1807124    0    0     0    48  416  503  0  0 100  0  0  0
 0  0      0 4983368 149364 1807124    0    0     0     0  129  106  0  0 100  0  0  0
```

`vmstat` 매뉴얼은 `b`를 "I/O가 끝나기를 기다리며 막힌 프로세스 수"라고 쓴다. 이 값은 `/proc/stat`의 `procs_blocked`이고, 커널의 `fs/proc/stat.c`는 거기에 `nr_iowait()`를 찍는다. `nr_iowait`는 `io_schedule`처럼 `in_iowait` 표시를 하고 잠든 태스크만 센다. 소켓 대기는 `wait_woken`으로 `TASK_INTERRUPTIBLE`이 되고 이 표시를 하지 않는다. 그래서 네트워크를 기다리는 스레드는 `b`에도 `wa`에도 잡히지 않는다.

`b`가 오르는 건 주로 디스크 I/O를 기다리는 경우다. 이번에는 디스크 대기로 `b`를 올리는 장면은 만들지 않았다. 소켓 대기를 찾을 때는 `b` 대신 위 표의 `/proc`과 `wchan`을 본다.

## 꼬리 질문

### 디스크 파일 read도 epoll로 non-blocking이 될까?

안 된다. 일반 파일 fd를 epoll에 등록해 봤다.

```text
openat(AT_FDCWD, "/etc/hostname", O_RDONLY|O_NONBLOCK|O_CLOEXEC) = 4
epoll_ctl(3, EPOLL_CTL_ADD, 4, {events=EPOLLIN, data=0xffff00000004}) = -1 EPERM (Operation not permitted)
epoll_ctl(3, EPOLL_CTL_ADD, 5, {events=EPOLLIN, data=0xffff00000005}) = 0
```

일반 파일(4번)은 `EPERM`, 소켓(5번)은 등록됐다. `epoll_ctl(2)`의 `EPERM` 설명이 "fd가 epoll을 지원하지 않는다. 일반 파일이나 디렉터리일 때 생길 수 있다"다. `O_NONBLOCK`도 소용없다. `open(2)`은 이 플래그가 일반 파일과 블록 장치에는 효과가 없고, 장치 작업이 필요하면 플래그와 상관없이 잠깐 block한다고 적는다. 위에서 `O_NONBLOCK`으로 연 파일도 `EAGAIN` 없이 내용을 돌려줬다.

일반 파일은 "읽을 준비가 됐다"는 알림이 없다. 페이지 캐시에 없으면 디스크를 읽을 때까지 그 스레드가 기다린다. 기다리지 않으려면 요청을 넣고 완료를 나중에 받는 다른 인터페이스가 필요하고, Linux에서는 `io_uring`이 그 자리다. 이번에는 `io_uring`을 돌려 보지 않았다. 가상 스레드가 파일을 읽을 때 캐리어를 붙잡는 이유도 여기 있다.

### S와 D는 무엇이 다를까?

`S`는 `TASK_INTERRUPTIBLE`, `D`는 `TASK_UNINTERRUPTIBLE`이다. 소켓 대기는 위 소스대로 `TASK_INTERRUPTIBLE`이라 시그널이 오면 깨어날 수 있다. `D`는 시그널로도 깨우지 않는 대기다. 커널의 `kernel/sched/loadavg.c`는 로드 애버리지를 셀 때 실행 중인 태스크에 `nr_uninterruptible`을 더한다. 그래서 `D`는 CPU를 안 써도 로드 애버리지를 올리고, 소켓에서 자는 `S` 2,000개는 올리지 않는다.

### strace를 붙이면 측정값이 달라질까?

달라진다. 맨 앞의 70번 스레드에 `strace`를 4초 붙였다 떼는 동안 `voluntary_ctxt_switches`가 10에서 15로 늘었다. 데이터는 아직 오지 않았는데 스레드가 다섯 번 더 CPU를 내놓았다는 뜻이다. `strace`는 ptrace로 시스템 콜마다 대상 스레드를 멈춰 세우니, 붙인 순간과 뗀 순간에 자던 `read`가 깨어났다가 다시 잠든 것으로 보인다. 원인을 소스로 확인하지는 않았다. 그래서 앞에서 인용한 `status`와 `schedstat` 값은 `strace`를 붙이기 전에 읽은 것이다.

---

이번에 확인하지 못한 것도 남긴다. 실제 NIC의 인터럽트부터 `sock_def_readable`까지는 소스로만 따라갔고, 측정은 루프백이었다. 두 CPU 사이 컨텍스트 스위치 8.7µs가 VM의 유휴 CPU 깨우기 때문인지는 따로 쪼개 보지 않았다. 디스크 대기로 `b`가 오르는 장면과 `io_uring`도 다음에 돌려 볼 것으로 둔다.

## 참고한 1차 자료

- [read(2)](https://man7.org/linux/man-pages/man2/read.2.html): `EAGAIN`과 `O_NONBLOCK`
- [epoll(7)](https://man7.org/linux/man-pages/man7/epoll.7.html), [epoll_ctl(2)](https://man7.org/linux/man-pages/man2/epoll_ctl.2.html): 일반 파일의 `EPERM`
- [open(2)](https://man7.org/linux/man-pages/man2/open.2.html): 일반 파일에서 `O_NONBLOCK`의 효과
- [proc_stat(5)](https://man7.org/linux/man-pages/man5/proc_stat.5.html), [vmstat(8)](https://man7.org/linux/man-pages/man8/vmstat.8.html): `procs_blocked`와 `b`
- Linux 소스: [net/core/sock.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/net/core/sock.c)의 `sk_wait_data`와 `sock_def_readable`, [include/net/sock.h](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/include/net/sock.h)의 `sk_wait_event`, [kernel/sched/wait.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/kernel/sched/wait.c)의 `wait_woken`, [fs/proc/stat.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/fs/proc/stat.c), [kernel/sched/core.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/kernel/sched/core.c)의 `nr_iowait`, [kernel/sched/loadavg.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/kernel/sched/loadavg.c)
- [JEP 444: Virtual Threads](https://openjdk.org/jeps/444), [JEP 491: Synchronize Virtual Threads without Pinning](https://openjdk.org/jeps/491)
- OpenJDK jdk-25+36 소스: [Thread.java](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/share/classes/java/lang/Thread.java)의 `Thread.State`, [Poller.java](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/share/classes/sun/nio/ch/Poller.java), [Linux DefaultPollerProvider.java](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/linux/classes/sun/nio/ch/DefaultPollerProvider.java)
- [Apache Tomcat 10.1 HTTP Connector](https://tomcat.apache.org/tomcat-10.1-doc/config/http.html): `maxThreads` 기본값 200

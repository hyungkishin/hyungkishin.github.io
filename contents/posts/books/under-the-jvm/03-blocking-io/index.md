---
title: "소켓 read에서 자고 있는데 jstack엔 RUNNABLE"
description: "소켓을 기다리는 스레드는 vmstat의 b를 보면 된다고 생각했다. 이 숫자에 누가 들어가는지 찾아보니 read에서 잠든 스레드가 빠져 있었다."
date: 2026-12-08
update: 2026-12-08
tags:
  - Linux
  - JVM
  - 동시성
  - 가상 스레드
---

DB에 쿼리를 날리고 한참 동안 응답이 안 온다고 하자. 아래 세 줄 중에 두 번째 줄에 걸려 있을 거다.

```java
String request = readLine(in);
Row row = db.query(request);
write(out, render(row));
```

리눅스에서 DB 드라이버가 TCP 소켓의 `InputStream.read`로 응답을 읽는 경우다. 스레드 덤프를 떠 보면 맨 위에 `SocketDispatcher.read0`이 있고 상태는 `RUNNABLE`일 수 있다. [나는 이런 스레드가 얼마나 밀렸는지 `vmstat`의 `b`하고 `wa`를 보면 된다고 했다](/books/keyword-study/03-jit-hardware/). 소켓에서 기다리는 것도 I/O 대기니까.

`vmstat` 매뉴얼에 `b`는 I/O가 끝나길 기다리며 막힌 프로세스 수라고 돼 있다. 그 숫자를 어디서 갖고 오나 봤더니 `/proc/stat`의 `procs_blocked`다. 이걸 찍는 `fs/proc/stat.c`까지 가면 함수 이름이 `nr_iowait()`다. 커널에서 잠들 때 iowait 표시를 해 놔야 여기에 들어간다.

## read가 리턴을 못 한 데까지

`read(2)` 매뉴얼에 기다린다는 얘기가 오류 항목에 있다.

```text
EAGAIN or EWOULDBLOCK
       The file descriptor fd refers to a socket and has been
       marked nonblocking (O_NONBLOCK), and the read would block.
```

읽을 게 없어서 기다려야 하는데 소켓에 `O_NONBLOCK`을 켜 놨으면 `read`가 바로 실패하고 `errno`에 `EAGAIN`이나 `EWOULDBLOCK`이 들어간다. 자바에서 `SocketChannel.configureBlocking(false)` 해 놓고 읽을 게 없을 때 `read`가 0을 돌려주는 경우다. ( 소켓이 닫혀서 더 읽을 게 없는 경우는 빼고. )

평소에 `Socket`으로 읽을 때도 저걸 켜나 싶어서 JDK 25의 `NioSocketImpl`을 봤다. `implRead`에서 읽기 직전에 이 메서드를 부른다. 중간에 `assert` 한 줄은 뺐다.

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

처음 만든 소켓으로 플랫폼 스레드가 타임아웃도 안 주고 읽으면 `if` 안에 들어갈 일이 없다. 그대로 `tryRead`에서 [`SocketDispatcher.read0`](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/unix/native/libnio/ch/SocketDispatcher.c)을 거쳐 리눅스의 `read`를 부른다. DB에서 아직 한 바이트도 안 보냈으니 수신 큐가 비어 있다.

TCP 쪽 `tcp_recvmsg`를 따라 내려가면 `sk_wait_data`를 부르는 데가 나온다. [리눅스 6.12의 `net/core/sock.c`](https://github.com/torvalds/linux/blob/v6.12/net/core/sock.c)에서 일부만 가져왔다.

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

여기서 큐가 두 개 나온다. `sk_receive_queue`에 들어가는 건 DB가 보내 준 데이터고, `add_wait_queue`로 `sk_sleep(sk)` 쪽에 등록한 건 지금 읽고 있는 스레드다. 데이터가 오면 깨워 달라고.

이미 비어 있는 걸 보고 왔는데 바로 밑에서 `skb_peek_tail`로 수신 큐 끝을 또 본다. 그사이 들어오면 잘 필요가 없으니까. 저 비교식을 넘겨받은 `include/net/sock.h`의 `sk_wait_event`가 소켓 락을 놓고 나서 `__condition` 자리에 대입해 실행한다.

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

여전히 비었다. `if (!__rc)`에 걸려 `wait_woken`으로 들어간다. 여기서 자기 상태를 `TASK_INTERRUPTIBLE`로 바꾸고 그새 깨우러 온 쪽도 없으면 `schedule_timeout`을 부른다. 이제 스케줄러가 다른 스레드에 CPU를 줄 수 있다.

[`io_schedule_prepare`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/core.c)에서처럼 `current->in_iowait = 1`을 해 주는 데가 없다. 소켓에서 이렇게 자는 스레드가 천 개라고 `b`가 천이 될 리가 없었다. 다른 I/O 대기가 없으면 0이다. `wa`는 CPU가 놀면서 I/O를 기다린 시간의 비율인데 이쪽도 저 소켓 대기를 세 주지 않는다.

## 깨운 다음에도 read 안에 있다

TCP에서 데이터를 받아 수신 큐에 넣고 `sk->sk_data_ready(sk)`를 부른다. 보통의 TCP 소켓이면 저기 들어 있는 함수가 `sock_def_readable`이다.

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

`wq->wait`가 아까 스레드를 넣어 둔 쪽이다. 그림에서 A가 DB 응답을 기다리던 스레드고, 그동안 B가 CPU를 쓰고 있다.

![fd 7에서 한 바이트를 기다리는 A가 소켓 대기 큐에서 잠든다. 데이터가 도착하고 CPU를 다시 배정받은 뒤에야 A의 read가 1을 돌려준다.](./read-sleep-wake.svg)

`wake_up`으로 A를 깨운 데서부터 맨 밑의 `read() = 1`까지가 좀 남았다. 일단 실행할 수 있게 됐으니 CPU를 받아야 하고, `wait_woken`에서 돌아와 소켓 락을 다시 잡고 수신 큐를 본다. 이번엔 데이터가 있으니 사용자 버퍼에 한 바이트를 복사해 주고 `read`가 끝난다. DB 응답이 그 한 바이트로 끝날 리도 없으니 드라이버에서 다음 `read`를 또 부를 수 있다.

자는 동안 자바 코드에선 `db.query` 안에 있고 덤프에선 계속 `RUNNABLE`이다. `Thread.State` 소스에 그 뒷말이 있었다.

```text
Thread state for a runnable thread.  A thread in the runnable
state is executing in the Java virtual machine but it may
be waiting for other resources from the operating system
such as processor.
```

자바에서 모니터를 얻으려고 기다리면 `BLOCKED`, 기한 없이 `Object.wait()`나 `LockSupport.park()`로 기다리면 `WAITING`이다. 저 예제에선 네이티브 메서드에 들어간 뒤에 커널에서 재웠다. 리눅스가 A에다 `TASK_INTERRUPTIBLE`이라고 써 놓을 때 자바 스레드 상태까지 고쳐 주진 않는다.

## 같은 스레드를 리눅스에서 찾기

플랫폼 스레드라 `jstack`에서 `nid=`를 찾으면 된다. `0x`가 붙었으면 10진수로 바꾼 게 리눅스 스레드 번호다. 같은 PID 네임스페이스에서 JVM의 프로세스 번호를 `PID`, 이 번호를 `TID`에 넣어 두고 본다.

```bash
t=/proc/$PID/task/$TID
grep State "$t/status"
cat "$t/wchan"
cat "$t/stack"
```

아까 그림에서 B가 돌고 A는 자고 있을 때라면 A의 `State`가 `S (sleeping)`다. `wchan`에 `wait_woken`이 보인다고 다 DB 쿼리를 기다리는 건 아니다. 커널 스택에 `sk_wait_data`, `tcp_recvmsg`가 있는지, 자바 쪽 `read0` 밑에는 어느 드라이버가 있는지까지 봐야겠다. 커널 설정이나 권한에 따라 `wchan`이 0이거나 `stack`을 못 읽을 수도 있다.

`jstack`을 두 번 떠서 같은 스레드의 `cpu=`를 빼면 그동안 쓴 CPU 시간이 나온다. 하나도 안 늘었으면 자고 있었을 수도 있고, 기껏 깨워 놨는데 CPU 차례가 안 왔을 수도 있다. 뒤의 경우엔 리눅스에서 `R`로 잡힌다. 로드 애버리지에도 실행 대기 중인 쪽은 들어가고 소켓에서 자는 `S`는 빠진다. 디스크를 기다릴 때 흔히 보는 `D`는 자는 중에도 로드를 올릴 수 있다.

스레드가 많으면 대기 위치가 같은 것끼리 세 볼 수 있다.

```bash
for t in /proc/"$PID"/task/*; do
    cat "$t/wchan"
    echo
done | sort | uniq -c | sort -rn | head
```

타임아웃을 줬다면 아까 `timed`가 참이라 소켓을 non-blocking으로 바꾼다. 이때는 플랫폼 스레드가 `poll`에서 남은 시간만큼 기다릴 수 있다. `wait_woken`만 골라 세면 이쪽도 빼먹는다.

`read` 한 번이 얼마 만에 돌아오나 보려면 `strace -tt -T -e trace=read -p "$TID"`로 반환값 옆의 시간을 본다. 붙이고 떼면서 대상 스레드를 세울 수 있으니 문맥 교환 횟수까지 볼 거면 `status`부터 읽는다.

맥에서 `sample <pid>`로 볼 수 있는 건 사용자 쪽 스택까지다. `libsystem_kernel.dylib`의 `read`가 여러 번 잡혀도 그 횟수로 CPU를 얼마나 썼는지는 모른다. `dtruss`는 권한이 필요하고 SIP 때문에 제한도 있다. 위 리눅스 경로는 소스를 읽고 적은 거라 실제 서버에서 채집한 덤프는 없다.

## db.query 다음 줄

처음 코드에서 `Row row`를 어디에다 보관할지는 생각할 일도 없었다. `db.query`가 끝나면 바로 다음 줄에서 `render(row)` 하면 된다. 그 한 줄을 기다려 주느라 요청을 맡은 스레드 하나가 그동안 다른 요청을 못 받는다.

톰캣 10.1에서 별도 Executor 없이 기본 `maxThreads` 200을 쓴다고 치자. 200개가 다 DB 응답을 기다리면 CPU가 남아도 201번째 요청을 맡을 스레드가 없다. 요청마다 딱 1초씩 스레드를 잡고 있고 다른 데서는 하나도 안 밀려야 초당 200건이다. DB 커넥션도 200개를 내줄 수 있다는 가정까지 들어가 있다.

풀을 키우면 플랫폼 스레드마다 스택도 더 잡는다. `java -XX:+PrintFlagsFinal -version | grep ThreadStackSize`로 본 크기에 200을 곱해도 물리 메모리를 그만큼 쓰고 있다는 뜻은 아니다. `-XX:NativeMemoryTracking=summary`로 띄웠다면 `jcmd "$PID" VM.native_memory summary`의 Thread에서 예약한 주소 공간(`reserved`)하고 실제로 쓸 수 있게 잡은 양(`committed`)을 따로 볼 수 있다.

아까 소켓에 `O_NONBLOCK`을 켜면 읽을 게 없다고 바로 돌아온다. 그렇다고 `read`를 계속 부르고 있을 거면 차라리 자는 게 낫겠다. 여러 소켓을 걸어 놓고 그중 읽을 게 생긴 것만 알려 달라고 할 수 있는 게 리눅스의 `epoll`이다.

![네 연결 중 fd 6으로만 데이터가 들어왔다. 왼쪽은 6번을 맡은 스레드가 깨어나고 오른쪽은 epoll_wait에서 기다리던 루프가 6번을 읽는다.](./pool-vs-epoll.svg)

오른쪽도 잔다. 다만 `epoll_wait`에서 자던 스레드 하나가 네 연결을 다 맡았다. `sock_def_readable`이 이번에는 epoll 쪽을 깨운다. 자바 NIO의 `Selector`가 리눅스에서 이걸 쓴다.

Netty에서 이렇게 이벤트 루프를 써도 6번 데이터를 읽고 나서 맨 위에 쓴 `db.query`를 그 자리에서 그대로 부르면 DB가 응답할 때까지 5번, 7번, 8번도 못 읽는다. 쿼리를 다른 데 맡기고 나중에 결과를 받으려면 그게 몇 번 요청이었고 어디까지 처리했는지 챙겨 놔야 한다.

맨 위 코드 그대로 가상 스레드에서 돌리면 `configureNonBlockingIfNeeded`의 `isVirtual()`에 걸린다. 읽을 게 없으면 JDK가 소켓을 폴러에 등록하고 가상 스레드를 `park`한다. 이때는 기한 없이 기다리면 자바에서도 `WAITING`이다. 가상 스레드를 돌리던 OS 스레드(캐리어)는 다른 일을 할 수 있다. 데이터가 와서 폴러가 깨워 주면 가상 스레드가 다시 `read`부터 해 본다.

일반 파일도 이렇게 되면 좋겠는데 `O_NONBLOCK`을 줘도 디스크를 기다릴 수 있고 `epoll_ctl`에서 등록을 거절할 수도 있다. 파일 I/O로 캐리어가 붙들리면 스케줄러가 잠깐 스레드를 더 쓰기도 한다. 네이티브 코드 안에서 기다리느라 가상 스레드가 캐리어에서 못 내려오는 경우도 있다. JEP 444에 같이 나오던 `synchronized` 때문에 못 내려오는 문제는 JDK 24에서 풀렸다. 디스크 대기가 `b`에 잡히는 과정하고 `io_uring`까지는 못 봤다.

가상 스레드로 바꿔도 처음 계산에서 마음대로 늘려 놓은 게 하나 남았다. DB 커넥션을 200개나 쓸 수 있다고 했다. 20개만 빌려 쓸 수 있으면 200개가 다 `read0`에서 기다릴 수가 없다. 스무 개가 응답을 기다리는 동안 나머지 180개는 커넥션을 얻어야 `read`라도 한 번 해 볼 수 있다.

## 참고한 1차 자료

- [read(2)](https://man7.org/linux/man-pages/man2/read.2.html), [open(2)](https://man7.org/linux/man-pages/man2/open.2.html), [epoll(7)](https://man7.org/linux/man-pages/man7/epoll.7.html), [epoll_ctl(2)](https://man7.org/linux/man-pages/man2/epoll_ctl.2.html)
- [proc_stat(5)](https://man7.org/linux/man-pages/man5/proc_stat.5.html), [vmstat(8)](https://man7.org/linux/man-pages/man8/vmstat.8.html)
- 리눅스 소스: [net/core/sock.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/net/core/sock.c)의 `sk_wait_data`와 `sock_def_readable`, [include/net/sock.h](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/include/net/sock.h)의 `sk_wait_event`, [kernel/sched/wait.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/kernel/sched/wait.c)의 `wait_woken`, [fs/proc/stat.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/fs/proc/stat.c), [kernel/sched/loadavg.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/kernel/sched/loadavg.c)
- OpenJDK jdk-25+36 소스: [Thread.java](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/share/classes/java/lang/Thread.java)의 `Thread.State`, [NioSocketImpl.java](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/share/classes/sun/nio/ch/NioSocketImpl.java)
- [JEP 444: Virtual Threads](https://openjdk.org/jeps/444), [JEP 491: Synchronize Virtual Threads without Pinning](https://openjdk.org/jeps/491)
- [Apache Tomcat 10.1 HTTP Connector](https://tomcat.apache.org/tomcat-10.1-doc/config/http.html): `maxThreads` 기본값 200

---
title: "blocking I/O는 왜 blocking이 될까"
description: "소켓 read()에서 데이터를 기다리는 스레드를 jstack은 RUNNABLE이라고 하고, 커널은 S로 재워 두고, vmstat의 b는 0이라고 한다. 누가 재우고 누가 깨우는지, 왜 세 도구의 답이 갈리는지, 그 대기에 무엇을 치르는지 리눅스 커널 소스와 JDK 소스로 따라간 노트."
date: 2026-12-08
update: 2026-12-08
tags:
  - Linux
  - JVM
  - 동시성
  - 가상 스레드
---

소켓 `read()`에서 데이터를 기다리는 스레드를 세 군데에 물으면 답이 셋이다. `jstack`은 RUNNABLE, 리눅스의 `/proc`은 `S (sleeping)`, `vmstat`의 `b` 칸은 0이다. 내 노트에는 이렇게 적혀 있었다.

```text
blocking I/O: read() 시스템 콜이 커널에서 데이터 올 때까지 스레드를 sleep(대기 큐)시킴.
증명: vmstat의 b(I/O 대기로 막힌 프로세스)와 wa. 스레드 덤프에서 RUNNABLE인데 socketRead0에 있는 스레드.
```

첫 줄은 맞다. 둘째 줄의 `vmstat` 부분은 소켓 대기에는 틀렸다. 왜 틀렸는지 알려면 첫 줄의 "재운다"가 커널 안에서 정확히 무엇인지부터 봐야 했다.

## 막기로 정한 건 JVM이 아니다

`read(2)` 매뉴얼의 오류 항목에 답이 있다.

```text
EAGAIN or EWOULDBLOCK
       The file descriptor fd refers to a socket and has been
       marked nonblocking (O_NONBLOCK), and the read would block.
```

파일 디스크립터(fd)에 `O_NONBLOCK`이 붙어 있으면, 읽을 데이터가 없을 때 `read`는 기다리지 않고 `EAGAIN`을 돌려준다. 붙어 있지 않으면 "read would block" 상황에서 정말로 block한다. 막을지 말지는 커널이 fd 플래그 하나를 보고 정한다.

자바 쪽에서는 `SocketChannel.configureBlocking(false)`가 이 플래그를 켠다. 그러면 데이터가 없는 소켓을 읽어도 `read`가 바로 0바이트를 돌려준다. 그럼 평범한 `Socket.getInputStream().read()`는 어느 쪽일까? JDK 25의 `NioSocketImpl`이 읽기 전에 소켓 모드를 정한다.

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

타임아웃을 걸지 않았고 플랫폼 스레드라면 소켓을 blocking 그대로 둔다. 그 상태에서 네이티브 메서드 `SocketDispatcher.read0`이 커널의 `read`를 부르고, 데이터가 없으면 커널이 스레드를 재운다.

## 커널은 어디서 재울까

리눅스에서 TCP 소켓의 `read`는 `tcp_recvmsg`까지 내려가 수신 큐를 본다. 큐가 비었으면 `net/core/sock.c`의 `sk_wait_data`로 들어간다.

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

`add_wait_queue`가 이 스레드를 소켓의 대기 큐에 건다. 노트에 적은 "대기 큐"가 이것이다. 그다음 `sk_wait_event`가 수신 큐의 마지막 패킷이 아까 본 것과 달라졌는지 본다. 같으면 새 데이터가 없다는 뜻이다. 이 매크로는 `include/net/sock.h`에 있다.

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

조건이 거짓이면 `wait_woken(..., TASK_INTERRUPTIBLE, ...)`을 부른다. `wait_woken`은 현재 스레드의 상태를 `TASK_INTERRUPTIBLE`로 바꾸고 스케줄러에 CPU를 돌려준다. 스케줄러는 실행 큐에서 다른 스레드를 골라 이 코어에 올린다. blocking이라는 말이 가리키는 건 결국 이 `if (!__rc)` 한 줄이다. 데이터가 있으면 복사하고 돌아가고, 없으면 잔다.

깨우는 쪽은 같은 파일의 `sock_def_readable`이다. TCP가 받은 세그먼트를 수신 큐에 붙인 뒤 `sk->sk_data_ready(sk)`를 부르는데, 일반 소켓에서 이 함수 포인터가 `sock_def_readable`이다.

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

대기 큐에 자는 스레드가 있으면 깨운다. 깨어난 스레드는 바로 달리지 않고 실행 큐에 들어간다. 스케줄러가 CPU를 주면 `wait_woken`에서 돌아와 조건을 다시 보고, 이번에는 데이터가 있으니 커널 버퍼의 바이트를 사용자 버퍼로 복사한다. 그제야 `read()`가 반환된다.

![스레드 A가 read(fd 7)로 커널에 들어가 tcp_recvmsg에서 수신 큐가 비어 있는 것을 본다. sk_wait_data가 스레드를 소켓 대기 큐에 걸고 TASK_INTERRUPTIBLE로 재운다. 스케줄러는 CPU를 스레드 B에 준다. NIC 인터럽트와 softirq가 패킷을 수신 큐에 붙이면 sock_def_readable이 스레드 A를 깨워 실행 큐로 옮긴다. CPU를 다시 받은 스레드 A가 데이터를 사용자 버퍼로 복사하고 read()가 반환된다.](./read-sleep-wake.svg)

그러니까 blocking에서 멈추는 건 CPU가 아니다. 그 스레드의 진행이 멈춘다. CPU는 그 스레드를 기다려 주지 않고 다른 일을 한다.

## 세 도구의 답은 왜 갈릴까

### jstack이 RUNNABLE이라고 하는 이유

`Thread.State.RUNNABLE`의 JDK 소스 주석은 이렇다.

```text
Thread state for a runnable thread.  A thread in the runnable
state is executing in the Java virtual machine but it may
be waiting for other resources from the operating system
such as processor.
```

JVM이 상태를 바꾸는 건 자기가 아는 대기뿐이다. 모니터 락을 기다리면 BLOCKED, `wait()`나 `park()`면 WAITING이다. 네이티브 메서드 `read0` 안에서 커널이 재운 건 JVM의 상태 기계 밖의 일이라 RUNNABLE로 남는다. 노트의 "RUNNABLE인데 socketRead0에 있는 스레드"는 맞았다. JDK 25에서는 메서드 이름이 `SocketDispatcher.read0`으로 바뀌었을 뿐이다.

그래서 스레드 덤프의 RUNNABLE을 CPU를 쓰는 중이라는 뜻으로 읽으면 안 된다. 스택 맨 위가 네이티브 I/O 메서드인지 같이 본다. JDK 25의 `jstack`은 스레드마다 `cpu=`로 누적 CPU 시간을 찍으니, 시간 간격을 두고 두 번 떠서 이 값이 늘지 않는다면 자고 있는 것이다.

### /proc은 커널의 상태를 그대로 보여 준다

리눅스는 스레드마다 `/proc/<pid>/task/<tid>/` 아래에 상태를 둔다. `jstack` 출력에서 스레드 이름 옆 대괄호나 `nid=`에 찍힌 번호가 `tid`다.

```bash
grep State /proc/<pid>/task/<tid>/status   # State: S (sleeping) 이 나와야 한다
cat /proc/<pid>/task/<tid>/wchan           # 잠든 커널 함수. 소켓 read라면 wait_woken
cat /proc/<pid>/task/<tid>/stack           # 커널 호출 스택. root 권한이 필요하다
```

`S`가 `TASK_INTERRUPTIBLE`이다. `stack`을 읽을 수 있다면 아래에서부터 시스템 콜 진입, `vfs_read`, `sock_read_iter`, `tcp_recvmsg`, `sk_wait_data`, `wait_woken` 순서로 위 소스의 경로가 그대로 보여야 한다. 컨테이너 안이라면 기본 권한으로는 `stack`이 거부될 수 있다.

시스템 콜 단위로 보려면 `strace -tt -T -e trace=read -p <tid>`를 붙인다. `read(` 뒤에서 멈춰 있다가 데이터가 오면 반환값과 함께 걸린 시간이 꺾쇠 안에 찍힌다. 다만 `strace`는 ptrace로 대상 스레드를 멈춰 세우는 도구라서, 붙이고 떼는 순간 잠든 `read`를 흔들 수 있다. `status`의 문맥 교환 횟수 같은 값은 `strace`를 붙이기 전에 읽어 둔다.

macOS에서는 이 경로가 막힌다. `strace`가 없고, 대신 떠오르는 `dtruss`는 DTrace 기반이라 root 권한이 필요하고, 시스템 무결성 보호(SIP)가 켜져 있으면 그마저 제한된다. 권한 없이 쓸 수 있는 건 `sample <pid>`다. 스레드별 사용자 공간 스택을 모아 주는데, 기다리는 스레드라면 맨 끝이 `libsystem_kernel.dylib`의 `read`에서 끝나야 한다. 커널 안쪽은 보이지 않는다. 그리고 `sample`이 찍는 숫자는 그 스택이 샘플에 잡힌 횟수라서, 자고 있는 스레드든 일하는 스레드든 같은 값이 나올 수 있다. CPU 사용량으로 읽으면 안 된다. 커널 경로까지 보려면 리눅스에서 보는 편이 낫다.

### vmstat의 b는 왜 0일까

노트에서 틀린 줄이 여기다. `vmstat(8)` 매뉴얼은 `b`를 I/O가 끝나기를 기다리며 막힌 프로세스 수라고 설명한다. 이름만 보면 소켓 대기도 들어갈 것 같다.

이 값의 출처를 따라가면 `/proc/stat`의 `procs_blocked`다. 커널의 `fs/proc/stat.c`는 이 줄에 `nr_iowait()`를 찍고, `nr_iowait`는 `io_schedule`처럼 iowait 표시를 하고 잠든 태스크만 센다. 소켓 대기는 위에서 본 대로 `wait_woken`으로 `TASK_INTERRUPTIBLE`이 될 뿐 이 표시를 하지 않는다. 그래서 네트워크를 기다리는 스레드는 몇 개가 있든 `b`에도 `wa`에도 잡히지 않는다. `b`가 오르는 건 주로 디스크 I/O를 기다리는 경우다.

로드 애버리지도 비슷하다. `kernel/sched/loadavg.c`는 실행 중인 태스크에 `nr_uninterruptible`을 더해 센다. 시그널로도 깨울 수 없는 `D` 상태는 CPU를 쓰지 않아도 로드를 올리지만, 소켓에서 자는 `S`는 올리지 않는다.

소켓 대기를 찾을 때는 `b` 대신 `/proc`의 상태와 `wchan`을 본다. 여러 스레드를 한 번에 세려면 이렇게 돈다.

```bash
for t in /proc/<pid>/task/*; do cat $t/wchan; echo; done | sort | uniq -c | sort -rn | head
```

소켓 `read`에서 자는 스레드가 많다면 `wait_woken`이 위에 몰려 있어야 한다. 소켓에 타임아웃을 걸었다면 `NioSocketImpl`이 소켓을 non-blocking으로 바꾸고 `poll`로 기다리니, 그때는 `poll` 계열 함수 이름이 보일 것이다.

## 그럼 왜 기본이 blocking일까

non-blocking `read`가 0을 돌려주면 다음 질문이 생긴다. 그럼 언제 다시 읽나? 계속 다시 부르면 기다리는 내내 시스템 콜을 버린다. 제대로 하려면 "읽을 수 있게 되면 알려 달라"고 커널에 등록하고, 알림이 오면 어느 연결의 어느 단계였는지 꺼내 이어 가야 한다. 연결마다 상태를 손으로 들고 다니는 코드가 된다.

blocking `read`는 그 일을 커널과 스레드 스택에 맡긴다. 어디까지 읽었는지는 스택에 그대로 있고, 코드는 위에서 아래로 읽힌다.

```java
String request = readLine(in);     // 요청을 다 받을 때까지 잔다
Row row = db.query(request);       // DB 응답이 올 때까지 잔다
write(out, render(row));
```

대가는 기다리는 연결 하나에 스레드 하나다.

## 기다리는 스레드는 무엇을 잡고 있을까

자는 스레드는 CPU를 쓰지 않지만 공짜는 아니다. OS 스레드마다 스택을 예약하고, 크기는 `ThreadStackSize`가 정한다. 기본값은 플랫폼마다 다르니 `java -XX:+PrintFlagsFinal -version | grep ThreadStackSize`로 본다. 예약은 가상 주소 공간이라 실제로 쓰는 물리 메모리는 그보다 작다. 자는 스레드는 스택을 깊이 쓰지 않으니 커밋된 양이 예약보다 훨씬 적을 수 있다. `-XX:NativeMemoryTracking=summary`를 켜고 `jcmd <pid> VM.native_memory summary`의 Thread 항목에서 `reserved`와 `committed`를 나눠 보면 내 서비스의 값이 나온다.

메모리보다 먼저 부딪히는 건 스레드 수 상한이다. 톰캣 문서는 `maxThreads`를 동시에 처리할 수 있는 요청의 최대 수라고 설명하고, 기본값은 200이다. 요청 하나가 DB 응답을 blocking `read`로 기다리는 동안 그 요청의 스레드는 위의 `wait_woken`에 있다. 201번째 요청은 CPU가 놀고 있어도 스레드가 날 때까지 기다린다. 요청 하나가 1초 동안 DB를 기다린다면 이 서버는 초당 200건이 상한이고, 그 이상 들어온 요청은 앞 요청의 `read()`가 끝나기를 줄 서서 기다린다.

### epoll은 무엇을 바꿀까

`epoll(7)`은 fd 여러 개를 한 번에 지켜보다가 준비된 fd만 알려 준다. 소켓마다 `O_NONBLOCK`을 걸어 두고 스레드 하나가 `epoll_wait`에서 잔다. 데이터가 들어오면 같은 `sock_def_readable`이 이번에는 epoll 쪽을 깨운다. 깨어난 스레드는 준비된 소켓만 읽는다. 커널에서 자는 스레드가 연결 수가 아니라 이벤트 루프 수만큼으로 줄어든다. Java NIO의 `Selector`가 리눅스에서 epoll을 쓰고, Netty의 이벤트 루프가 그 위에 있다.

![왼쪽 blocking 스레드 풀에서는 연결마다 스레드가 하나씩 read()에서 잠들어 있고 데이터가 온 연결의 스레드만 깨어난다. 오른쪽 epoll 이벤트 루프에서는 네 연결이 epoll 인스턴스에 등록돼 있고 루프 스레드 하나가 epoll_wait에서 자다가 데이터가 온 연결만 읽는다.](./pool-vs-epoll.svg)

대신 "어디까지 읽었는지"를 스택이 아니라 코드가 들고 다녀야 한다. 그리고 이벤트 루프에서 blocking 호출을 하나라도 하면, 그 루프가 맡은 연결이 모두 같이 멈춘다. 스레드 풀이었다면 요청 하나만 멈췄을 일이다.

일반 파일은 이 방식에 들어오지 못한다. `epoll_ctl(2)`은 일반 파일이나 디렉터리를 등록하면 `EPERM`이 날 수 있다고 적고, `open(2)`은 `O_NONBLOCK`이 일반 파일에는 효과가 없다고 적는다. 디스크를 읽는 스레드는 플래그와 상관없이 기다린다.

### 가상 스레드는 두 쪽을 어떻게 다 가질까

코드는 blocking으로 쓰고, 커널 대기는 epoll로 한다. 위 `configureNonBlockingIfNeeded`에서 가상 스레드면 소켓을 non-blocking으로 바꾸던 조건이 그 출발점이다. `read`가 `EAGAIN`으로 돌아오면 가상 스레드는 소켓을 폴러에 등록하고 park하면서 캐리어 OS 스레드에서 내려온다. 비어 있는 캐리어는 다른 가상 스레드를 돌린다. 커널에서 자는 건 폴러 스레드뿐이다. 데이터가 오면 폴러가 가상 스레드를 unpark하고, 가상 스레드는 아무 캐리어에나 다시 올라가 `read`를 부른다. `Thread.getState()`도 이때는 RUNNABLE이 아니라 WAITING을 돌려준다. JVM이 아는 `park`로 기다리기 때문이다.

캐리어를 놓지 못하는 경우도 있다. JEP 444는 `synchronized` 안에서 blocking하는 경우와 네이티브 메서드 안에서 blocking하는 경우에 가상 스레드가 캐리어에 고정(pinned)된다고 적었다. `synchronized` 쪽은 JDK 24의 JEP 491에서 풀렸다. 파일 I/O는 앞에서 본 대로 epoll로 기다릴 수 없어서, JEP 444는 이때 캐리어가 붙잡히고 스케줄러가 플랫폼 스레드를 잠시 늘려 메운다고 설명한다.

## 운영에서는 어떻게 판단할까

동시에 기다리는 요청 수가 스레드 풀 크기보다 충분히 작다면 blocking I/O는 문제가 아니다. 코드가 읽기 쉽고, 스택 트레이스가 그대로 디버깅 도구가 된다. 동시 접속이 수십에서 수백인 내부 서비스라면 톰캣 기본 200으로 충분한 경우가 많다.

신경 써야 하는 신호는 이런 모양이다. CPU 사용률은 낮은데 응답 시간이 늘고, 스레드 덤프를 떠 보면 대부분이 RUNNABLE에 스택 맨 위가 `read0`이며, 톰캣의 활성 스레드 수가 `maxThreads`에 붙어 있다. 이때 `vmstat`의 `b`와 `wa`는 조용하다는 걸 기억해야 한다. 디스크 대기 지표만 보고 "I/O 대기는 없다"고 결론 내리면 네트워크 대기를 통째로 놓친다.

풀 크기를 늘리는 건 쉬운 대신 스레드마다 스택 메모리와 컨텍스트 스위치를 더 치른다. epoll 기반 이벤트 루프로 바꾸면 스레드는 줄지만 코드를 콜백이나 리액티브로 다시 써야 하고, 루프 안에 blocking 라이브러리가 하나라도 섞이면 전체가 멈춘다. JDK 21 이상이라면 가상 스레드가 코드 모양을 유지한 채 대기 비용을 줄이는 선택지다. 다만 가상 스레드도 1초 걸리는 DB를 0.5초로 만들지는 않는다. 실제 DB 앞에는 커넥션 풀이 있어서, 스레드 상한이 사라지면 이번에는 그 풀이 줄을 세운다.

소켓 대기가 `b`에 잡히지 않는다는 건 소스로 따라갔지만, 디스크 대기로 `b`가 오르는 모습과 `io_uring`이 파일 I/O의 대기를 어떻게 바꾸는지는 아직 읽지 못했다.

## 참고한 1차 자료

- [read(2)](https://man7.org/linux/man-pages/man2/read.2.html), [open(2)](https://man7.org/linux/man-pages/man2/open.2.html), [epoll(7)](https://man7.org/linux/man-pages/man7/epoll.7.html), [epoll_ctl(2)](https://man7.org/linux/man-pages/man2/epoll_ctl.2.html)
- [proc_stat(5)](https://man7.org/linux/man-pages/man5/proc_stat.5.html), [vmstat(8)](https://man7.org/linux/man-pages/man8/vmstat.8.html)
- 리눅스 소스: [net/core/sock.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/net/core/sock.c)의 `sk_wait_data`와 `sock_def_readable`, [include/net/sock.h](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/include/net/sock.h)의 `sk_wait_event`, [kernel/sched/wait.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/kernel/sched/wait.c)의 `wait_woken`, [fs/proc/stat.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/fs/proc/stat.c), [kernel/sched/loadavg.c](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/kernel/sched/loadavg.c)
- OpenJDK jdk-25+36 소스: [Thread.java](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/share/classes/java/lang/Thread.java)의 `Thread.State`, [NioSocketImpl.java](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/java.base/share/classes/sun/nio/ch/NioSocketImpl.java)
- [JEP 444: Virtual Threads](https://openjdk.org/jeps/444), [JEP 491: Synchronize Virtual Threads without Pinning](https://openjdk.org/jeps/491)
- [Apache Tomcat 10.1 HTTP Connector](https://tomcat.apache.org/tomcat-10.1-doc/config/http.html): `maxThreads` 기본값 200

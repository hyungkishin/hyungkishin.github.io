---
title: "8장. JVM은 컨테이너 안에서 무엇을 보고 자기를 맞출까"
description: "메모리 1400m, CPU 2개로 묶은 컨테이너에서 JVM은 G1이 아니라 Serial GC를 고른다. 메모리가 1792MB에 못 미치기 때문이다. JVM이 cgroup에서 읽는 두 파일을 OpenJDK 25 소스로 따라갔다."
date: 2026-11-17
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 컨테이너
---

메모리를 1400m, CPU를 2개로 묶은 컨테이너에서 JVM을 띄우면 GC는 G1이 아니라 Serial로 정해진다. 기본 GC는 G1이라고 하는데, 이 컨테이너에서는 아니다.

이유는 OpenJDK 25의 `os.cpp`에 있다. JVM은 CPU가 2개 이상이고 메모리가 2GB에서 256MB를 뺀 1792MB 이상일 때만 자기를 서버급 머신으로 본다. 1400m는 여기에 못 미친다. 호스트 메모리가 더 커도 JVM은 컨테이너 한도로 판단하고, 서버급이 아니니 G1 대신 Serial을 고른다.

## JVM은 어디서 한도를 읽을까

컨테이너의 CPU와 메모리 한도는 리눅스 커널의 cgroup이 건다.

가상 머신과 달리 하이퍼바이저가 없다. 컨테이너 안의 JVM은 호스트 커널을 직접 쓰니 호스트의 실제 CPU 수와 메모리를 그대로 볼 수 있다. 그 값으로 힙과 GC 스레드 수를 정하면 cgroup 한도를 넘는다. 그래서 JVM은 컨테이너 안에서 cgroup을 먼저 읽는다.

![컨테이너를 띄우면 cgroup에 memory.max와 cpu.max가 적힌다. JVM은 시작할 때 이 두 파일을 읽어 메모리 한도와 쓸 수 있는 CPU 수를 정하고, 그 값으로 최대 힙과 GC를 고른다. 메모리 1400m와 CPU 2개면 최대 힙은 기본 비율 25%로 350m가 되고, 메모리가 1792MB보다 작아 Serial GC를 고른다.](./cgroup-ergonomics.svg)

OpenJDK 25에서 cgroup v2를 읽는 코드는 `cgroupV2Subsystem_linux.cpp`다. 메모리 한도는 `memory.max`에서, CPU 할당량은 `cpu.max`에서 읽는다.

`cpu.max`에는 "할당량 주기" 두 숫자가 들어 있다. `cgroupUtil_linux.cpp`는 할당량을 주기로 나눠 올림한 값을 CPU 수로 삼는다. `--cpus=2`면 `200000 100000`이 적히고 CPU는 2개가 된다.

## 확인하는 법

```sh
docker run --rm -m 1400m --cpus=2 eclipse-temurin:25-jdk \
  java -XX:+PrintFlagsFinal -version | grep -E ' (MaxHeapSize|UseSerialGC|UseG1GC|CICompilerCount) '
```

소스대로라면 `MaxHeapSize`는 `MaxRAMPercentage` 기본값 25%를 1400MiB에 곱한 350MiB, 즉 367001600이 나와야 한다. `UseSerialGC`는 `true`, `UseG1GC`는 `false`다.

같은 명령에 `-XX:MaxRAMPercentage=70`을 붙이면 `MaxHeapSize`는 980MiB, 1027604480이 되어야 한다.

JVM이 cgroup에서 무엇을 읽었는지는 시작 로그로 볼 수 있다.

```sh
docker run --rm -m 1400m --cpus=2 eclipse-temurin:25-jdk java -Xlog:os+container=debug -version
```

메모리 한도와 CPU 할당량을 읽은 줄이 찍힌다.

1400m에서 힙에 980m를 주면 메타스페이스, 코드 캐시, 스레드 스택, GC 자료구조가 남은 420m에 들어가야 한다. 이 계산은 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 3-09에서 문제로 다시 풀었다. 『Optimizing Cloud Native Java』 8장의 클라우드 표준, 가상화, 이미지 이야기는 [키워드 학습 4편](/books/keyword-study/04-cloud-stack/)의 8-01부터 8-19까지에 정리했다.

## 아직 모르는 것

`cpu.max`가 `200000 100000`이면 100ms마다 CPU 시간 200ms를 쓸 수 있다. GC 스레드 여러 개가 한꺼번에 이 몫을 다 쓰면 남은 시간 동안 프로세스 전체가 멈출 것 같다. 이 throttling이 GC 멈춤과 어떻게 겹쳐 보이는지는 아직 모른다. 컨테이너 스케줄링은 9장에 나온다.

JVM이 cgroup 한도를 시작할 때 한 번만 읽는지, 실행 중에 한도가 바뀌면 다시 읽는지도 확인하지 못했다. 최대 힙은 시작할 때 정해지니 그대로일 것 같은데, CPU 수를 다시 읽는 코드가 있는지는 소스를 더 찾아봐야 한다.

## 참고자료

- 『Optimizing Cloud Native Java』 8장, 「Java Standards for the Cloud Stack」, 「Cloud Native Computing Foundation」, 「Virtualization」, 「Image Structure」, 「Building Images」, 「Running Containers」, 「Networking」
- [OpenJDK 25 os.cpp의 is_server_class_machine](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/runtime/os.cpp)
- [OpenJDK 25 cgroupV2Subsystem_linux.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/linux/cgroupV2Subsystem_linux.cpp)
- [OpenJDK 25 cgroupUtil_linux.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/linux/cgroupUtil_linux.cpp)
- [OpenJDK 25 gc_globals.hpp의 MaxRAMPercentage](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gc_globals.hpp)
- [리눅스 커널 cgroup v2 문서](https://docs.kernel.org/admin-guide/cgroup-v2.html)

---
title: "8장. JVM은 컨테이너 안에서 무엇을 보고 자기를 맞출까"
description: "메모리 1400m, CPU 2개인 컨테이너에서 JVM은 G1이 아니라 Serial GC를 고른다. 메모리가 1792MB에 못 미치기 때문이다."
date: 2026-11-17
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 컨테이너
---

5장에서 본 운영 설정에는 `-XX:+UseSerialGC`가 직접 적혀 있었다. 그런데 메모리 1400m, CPU 2개인 컨테이너라면 안 적어도 Serial이 된다.

OpenJDK 25의 `os.cpp`는 CPU가 2개 이상이고 메모리가 1792MB(2GB에서 256MB를 뺀 값) 이상일 때만 서버급 머신으로 본다. 1400m는 못 미친다. 서버급이 아니면 G1 대신 Serial이다.

호스트 메모리가 더 커도 소용없다. 컨테이너 안의 JVM은 cgroup의 `memory.max`와 `cpu.max`를 먼저 읽는다.

![컨테이너를 띄우면 cgroup에 memory.max와 cpu.max가 적힌다. JVM은 시작할 때 이 두 파일을 읽어 메모리 한도와 쓸 수 있는 CPU 수를 정하고, 그 값으로 최대 힙과 GC를 고른다. 메모리 1400m와 CPU 2개면 최대 힙은 기본 비율 25%로 350m가 되고, 메모리가 1792MB보다 작아 Serial GC를 고른다.](./cgroup-ergonomics.svg)

힙은 `MaxRAMPercentage` 기본값 25%면 350m, 70%면 980m다. 980m를 주면 메타스페이스, 코드 캐시, 스레드 스택이 남은 420m에 들어가야 한다. 이 계산은 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 3-09에서 풀었다.

`--cpus=2`면 `cpu.max`에 `200000 100000`이 적힌다. GC 스레드 여러 개가 이 몫을 한꺼번에 쓰면 남은 시간 동안 프로세스가 멈출 것 같은데, 그게 GC 멈춤과 어떻게 겹쳐 보이는지는 아직 모른다.

## 참고자료

- 『Optimizing Cloud Native Java』 8장, 「Java Standards for the Cloud Stack」, 「Cloud Native Computing Foundation」, 「Virtualization」, 「Image Structure」, 「Building Images」, 「Running Containers」, 「Networking」
- [OpenJDK 25 os.cpp의 is_server_class_machine](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/runtime/os.cpp)
- [OpenJDK 25 cgroupV2Subsystem_linux.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/linux/cgroupV2Subsystem_linux.cpp)
- [OpenJDK 25 cgroupUtil_linux.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/linux/cgroupUtil_linux.cpp)
- [OpenJDK 25 gc_globals.hpp의 MaxRAMPercentage](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gc_globals.hpp)
- [리눅스 커널 cgroup v2 문서](https://docs.kernel.org/admin-guide/cgroup-v2.html)

---
title: "8장. JVM은 컨테이너 안에서 무엇을 보고 자기를 맞출까"
description: "메모리 1400m, CPU 2개로 묶은 컨테이너에서 JVM은 G1이 아니라 Serial GC를 고른다. 메모리가 1792MB에 못 미치기 때문이다. 『Optimizing Cloud Native Java』 8장이 단일 JVM 모델을 깨고 클라우드 스택으로 넘어가는 이유를, JVM이 cgroup에서 읽는 두 파일로 따라갔다."
date: 2026-11-17
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 컨테이너
---

메모리를 1400m, CPU를 2개로 묶은 컨테이너에서 JVM을 띄우면 GC는 G1이 아니라 Serial로 정해진다. JDK 9부터 기본 GC가 G1이라고 알고 있었는데, 이 컨테이너에서는 그렇지 않다.

OpenJDK 25의 `os.cpp`에 그 이유가 있다. JVM은 CPU가 2개 이상이고 메모리가 2GB에서 256MB를 뺀 1792MB 이상일 때만 자기를 서버급 머신으로 본다. 1400m는 이 기준에 못 미친다. 서버급이 아니면 G1 대신 Serial을 고른다. 호스트에 메모리가 48GB 있어도, JVM이 보는 메모리는 컨테이너 한도다.

『Optimizing Cloud Native Java』 8장은 1장부터 7장까지 붙들고 있던 "JVM 하나"라는 틀을 여기서 깬다. JVM이 자기가 어디서 돌고 있는지를 잘못 알면, 앞 장에서 배운 GC와 JIT의 기본값이 모두 엉뚱한 숫자 위에서 정해진다.

## 단일 JVM에서 클러스터로

8장 첫 문단은 지금까지를 요약한다. 한 머신에서 자바 성능을 추론하는 것도 JVM 하위 시스템과 하드웨어 때문에 이미 어렵다. 이 장부터는 같은 자바 프로세스를 여러 개 수평으로 배치하는 플랫폼을 본다.

그리고 1장의 지표 일곱 개에 세 가지를 더한다. 비용 최적화, 신뢰성 최적화, 수평 확장이다. 클라우드 네이티브 환경에서 성능 엔지니어가 다룰 주제의 분류 자체가 바뀌었다는 게 저자들의 주장이다. 1장에서 효율을 클라우드 비용으로 이었던 대목이 여기서 장 하나의 주제가 된다.

장의 흐름은 클라우드 스택의 부품을 아래에서 위로 훑는다. 자바 쪽 표준으로 Jakarta EE와 MicroProfile을, 플랫폼 쪽으로 CNCF의 Kubernetes, Prometheus, OpenTelemetry를 소개한다. 그 아래에 가상화가 있다. 하이퍼바이저가 호스트 운영체제와 게스트 운영체제 사이에 간접 계층을 하나 두고, 클라우드는 그 위에서 가상 머신을 판다. 책은 가상화의 저수준 세부보다 작업에 맞는 VM 구성을 고르는 데서 얻는 게 더 크다고 정리한다.

## 이미지와 컨테이너는 따로 생각한다

이미지는 Dockerfile의 줄마다 쌓이는 층(layer)으로 만든다. 층은 파일 시스템에 대한 바뀌지 않는 변경이고, 빌드 캐시에 남아 다음 이미지의 재료가 된다. 그래서 자주 바뀌는 애플리케이션 jar를 가장 위층에 두고, 잘 안 바뀌는 JDK와 의존성은 아래층에 둔다. 책은 Jib처럼 의존성과 리소스와 클래스를 따로 층으로 나눠 바뀐 층만 다시 만드는 도구도 소개한다.

이미지 크기도 숫자로 나온다. Red Hat의 UBI Minimal은 압축 크기 37.1MB, 여기에 AMD64용 OpenJDK를 얹으면 147.8MB다. Windows AMD64용 Eclipse Temurin 이미지는 2.27GB까지 간다. 이미지가 크면 노드에 내려받는 시간이 길어지고, 책은 다음 장에서 이것이 스케줄링에 영향을 준다고 예고한다.

컨테이너는 그 이미지를 실행한 프로세스다. 책은 리눅스 커널의 두 기능으로 컨테이너를 설명한다. namespace는 호스트의 자원 가운데 무엇이 보이는지를 정하고, cgroup은 CPU와 메모리를 얼마나 쓸 수 있는지를 제한한다. 가상 머신과 달리 하이퍼바이저가 없다. 컨테이너 안의 애플리케이션은 호스트 커널을 직접 쓴다. 그래서 가볍고 빨리 뜬다.

맨 위의 Serial 이야기가 여기서 나온다. 하이퍼바이저가 없으니 JVM은 호스트의 실제 CPU 수와 메모리를 그대로 볼 수 있다. 그 값으로 힙과 GC 스레드 수를 정하면 cgroup 한도를 훌쩍 넘긴다. JVM이 컨테이너 안에서는 cgroup을 먼저 읽어야 하는 이유다.

![컨테이너를 띄우면 cgroup에 memory.max와 cpu.max가 적힌다. JVM은 시작할 때 이 두 파일을 읽어 메모리 한도와 쓸 수 있는 CPU 수를 정하고, 그 값으로 최대 힙과 GC를 고른다. 메모리 1400m와 CPU 2개면 최대 힙은 기본 비율 25%로 350m가 되고, 메모리가 1792MB보다 작아 Serial GC를 고른다.](./cgroup-ergonomics.svg)

## 확인하는 법

OpenJDK 25의 리눅스 코드에서 cgroup v2를 읽는 쪽은 `cgroupV2Subsystem_linux.cpp`다. 메모리 한도는 `memory.max`에서, CPU 할당량은 `cpu.max`에서 읽는다. `cpu.max`에는 "할당량 주기" 두 숫자가 들어 있고, `cgroupUtil_linux.cpp`는 할당량을 주기로 나눠 올림한 값을 쓸 수 있는 CPU 수로 삼는다. `--cpus=2`면 `200000 100000`이 적히고 CPU는 2개가 된다. 이 기능은 `UseContainerSupport` 플래그로 켜고 끄며, 기본값은 켜짐이다.

```sh
docker run --rm -m 1400m --cpus=2 eclipse-temurin:25-jdk \
  java -XX:+PrintFlagsFinal -version | grep -E ' (MaxHeapSize|UseSerialGC|UseG1GC|CICompilerCount) '
```

소스대로라면 이런 값이 나와야 한다. `MaxHeapSize`는 `MaxRAMPercentage` 기본값 25%를 1400MiB에 곱한 350MiB, 즉 367001600이다. 메모리가 1792MiB보다 작으니 `UseSerialGC`가 `true`, `UseG1GC`가 `false`다. 같은 명령에 `-XX:MaxRAMPercentage=70`을 붙이면 `MaxHeapSize`는 980MiB, 1027604480이 되어야 한다.

JVM이 cgroup에서 무엇을 읽었는지는 시작 로그로 본다.

```sh
docker run --rm -m 1400m --cpus=2 eclipse-temurin:25-jdk java -Xlog:os+container=debug -version
```

메모리 한도와 CPU 할당량을 읽은 줄이 찍힌다. 로그 항목 이름은 소스의 `log_debug(os, container)` 출력문에서 찾을 수 있다.

힙 바깥이 남는지도 따져야 한다. 1400m에서 힙에 980m를 주면 메타스페이스, 코드 캐시, 스레드 스택, GC 자료구조가 나머지 420m에 들어가야 한다. 이 계산은 [키워드 학습 2편](/books/keyword-study/02-jvm-gc/)의 3-09에서 문제로 다시 푼다. 8장 키워드는 [키워드 학습 4편](/books/keyword-study/04-cloud-stack/)의 8-01부터 8-23까지에 모아 두었다.

## 아직 모르는 것

컨테이너의 CPU 한도는 몇 개를 쓰느냐보다 주기마다 얼마나 쓰느냐로 걸린다. `cpu.max`가 `200000 100000`이면 100ms마다 CPU 시간 200ms를 쓸 수 있다. GC 스레드 여러 개가 한꺼번에 이 몫을 다 쓰면 나머지 시간 동안 프로세스 전체가 멈출 것 같은데, 이 throttling이 GC 멈춤과 어떻게 겹쳐 보이는지는 아직 모른다. 책은 9장에서 컨테이너 스케줄링을 다룬다고 하니 거기서 다시 볼 질문이다.

JVM이 cgroup 한도를 시작할 때 한 번만 읽는지, 실행 중에 한도가 바뀌면 다시 읽는지도 확인하지 못했다. 최대 힙은 시작할 때 정해지니 바뀌지 않을 것 같지만, CPU 수를 다시 읽는 코드가 있는지는 소스에서 더 찾아봐야 한다.

## 참고자료

- 『Optimizing Cloud Native Java』 8장, 「Java Standards for the Cloud Stack」, 「Cloud Native Computing Foundation」, 「Virtualization」, 「Image Structure」, 「Building Images」, 「Running Containers」, 「Networking」
- [OpenJDK 25 os.cpp의 is_server_class_machine](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/runtime/os.cpp)
- [OpenJDK 25 cgroupV2Subsystem_linux.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/linux/cgroupV2Subsystem_linux.cpp)
- [OpenJDK 25 cgroupUtil_linux.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/os/linux/cgroupUtil_linux.cpp)
- [OpenJDK 25 gc_globals.hpp의 MaxRAMPercentage](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/shared/gc_globals.hpp)
- [리눅스 커널 cgroup v2 문서](https://docs.kernel.org/admin-guide/cgroup-v2.html)

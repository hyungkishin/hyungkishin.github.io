---
title: "안 쓰는 삼성 폰이 어떻게 홈 서버가 되지?"
description: "맥북에서 폰의 8800번 포트로 접속하면 누가 응답하나 싶어 Homedroid 코드를 열었다. 그런데 Jellyfin을 깔 때는 파일 하나로 Alpine 리눅스가 있는지 확인한다."
date: 2027-01-01
update: 2027-01-01
tags:
  - 홈 서버
  - Android
  - Linux
  - Spring Boot
---

[국밥먹던도령의 쇼츠](https://youtube.com/shorts/ffUD61ps4LY)를 봤다. 안 쓰는 삼성 폰에 Homedroid라는 앱을 깔고 서버 시작을 누른다. 그러고는 컴퓨터에서 폰의 IP를 쳐서 들어간다.

이게 어떻게 가능해..?

맥북에 스프링 부트로 서버를 띄워 놓고 폰에서 맥북으로 접속한다고 했으면 이런 생각도 안 했을 거다. 맥북에 내장 톰캣이 떠 있으니까. 근데 거꾸로 폰에다 접속을 하네. 폰에서 누가 이 요청을 받지?

[Homedroid](https://github.com/sudiptacmd/homedroid)에서 [대시보드 포트 번호인 8800](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Config.kt#L333)을 찾아봤다. ( 폰에 설치해 본 건 아니고 소스를 봤다. )

```kotlin
val dashboardPort: Int get() = 8800
```

이 값을 가져다 쓰는 [Dashboard.kt](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Dashboard.kt#L32)를 보면

```kotlin
private val http = Http(cfg.dashboardPort, threads = 64, perAddress = 16, handler = ::handle)
```

`Http`가 무슨 라이브러린가 해서 [들어가 봤더니](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Http.kt#L171-L196) 직접 만들어 놨다.

```kotlin
bind(InetSocketAddress(bindAddress, port))
```

[ServerService](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/ServerService.kt#L239-L245)가 대시보드를 시작하면 Homedroid 앱 프로세스 안에서 `ServerSocket`을 만들고 8800번 포트에 바인딩한다.

`bindAddress`의 기본값은 `null`이다. 주소를 안 줬는데 이게 맥북에서 접속되는 이유다. 폰에 있는 로컬 주소 어느 쪽으로든 연결을 받겠다는 뜻이라서. 여기에 `127.0.0.1`을 넣으면 정작 폰에서는 잘 열리고 맥북에선 못 들어간다.

가령 집에서 내가 관리하는 와이파이에 두 기기를 물렸고 서로 통신이 된다고 하자. 폰이 받은 사설 IP가 `192.168.1.20`이면 맥북 브라우저에 칠 주소는 `http://192.168.1.20:8800/`이다.

![맥북에서 폰의 8800번으로 연결하면 Homedroid가 accept로 연결을 받고 GET / 요청에 대시보드 HTML을 돌려준다.](./dashboard.svg)

`accept()`에서 기다리던 스레드가 연결을 하나 받아서 스레드 풀에 넘긴다. 아까 `Http`에 마지막 인자로 넘긴 `handle`이 여기서 쓰인다. 요청을 읽어 [GET /이면 page(r)를 호출한다](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Dashboard.kt#L188). 처음 접속한 맥북에 [HTML을 내려주는 코드](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Dashboard.kt#L265-L273)까지 있다.

[스프링 부트에 내장 톰캣](https://docs.spring.io/spring-boot/reference/web/servlet.html)을 쓸 때도 내 애플리케이션을 실행한 자바 프로세스 안에서 톰캣이 포트를 열고 연결을 받는다. 컨트롤러에 `@GetMapping("/")`을 달아 뒀다면 내 메서드를 호출하기 한참 전에 이미 연결을 받은 셈이다.

## 리눅스는 언제 깔았지

영상 뒷부분에선 여기다 Jellyfin까지 깐다. 동영상을 폰에 넣어 두고 맥북에서 골라 볼 수 있게 해 주는 미디어 서버다. 그런데 소스에 [Alpine 리눅스가 깔려 있는지 확인하는 코드](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Alpine.kt#L13-L24)가 있다.

```kotlin
val root = File(paths.root, "alpine")
val installed get() = File(root, "etc/alpine-release").exists()
```

파일 하나 있으면 리눅스가 깔려 있다고..? 대시보드는 저 파일이 없어도 벌써 떠 있는데.

[안드로이드도 리눅스 커널을 쓴다](https://developer.android.com/guide/platform). 그러니 파일을 열고 소켓을 만들 때 일을 시킬 커널은 이미 폰에 있다. 그 위에서 도는 프로그램과 라이브러리, 설정 파일 등 사용자 공간이 다르다. 안드로이드에서 쓰는 C 라이브러리는 Bionic이고 Alpine은 musl을 쓴다.

Homedroid는 [SSH 서버](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Services.kt#L84) 같은 건 안드로이드용으로 빌드해서 앱에 같이 넣어 뒀다. 반면 Jellyfin을 돌릴 때 필요한 Alpine의 파일들은 앱의 [filesDir](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Paths.kt#L17) 아래에 풀어 둔다. 위 코드가 확인한 건 그중 `alpine/etc/alpine-release`라는 파일이 있냐는 거였다.

근데 Alpine 안에서 버전을 읽는 프로그램이야 `/etc/alpine-release`를 열지, 앞에 남의 앱 디렉터리까지 붙여서 열 리가 없잖아.

[실행 인자](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/java/dev/homedroid/Alpine.kt#L36-L47)에 `-r`로 저 디렉터리를 넘겨받는 게 [PRoot](https://github.com/proot-me/proot)다. 가령 프로그램이 파일을 열어 달라고 커널에 다음과 같이 시스템 콜을 한다고 치자.

```c
openat(AT_FDCWD, "/etc/alpine-release", O_RDONLY)
```

PRoot는 `ptrace`로 이 프로세스를 추적하다가 [openat의 두 번째 인자](https://github.com/proot-me/proot/blob/25dc6a3134891f98a79f57ce1c2c1b23ff15cad1/src/syscall/enter.c#L603-L617)를 바꾼다. 따로 연결한 디렉터리가 없다면 커널이 열 경로는 이렇게 된다. ( 앱의 파일 디렉터리를 아래에선 `<filesDir>`로 줄였다. )

```text
/etc/alpine-release
<filesDir>/alpine/etc/alpine-release
```

Homedroid가 [빌드하는 건 Termux 쪽에서 수정한 PRoot](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/native/build-proot.sh#L12)다. [그쪽 코드에서도](https://github.com/termux/proot/blob/v5.1.107.95/src/syscall/enter.c#L2636-L2653) 경로를 바꿀 때 넘기는 값이 `SYSARG_2`다.

가상 머신이면 게스트 커널까지 따로 띄우고 그만큼 메모리도 더 든다. [리눅스에서 도커](https://docs.docker.com/engine/security/)는 커널을 공유하면서 네임스페이스로 프로세스가 볼 범위를 나누고 cgroup으로 자원 사용량을 제한할 수 있다. Homedroid에선 컨테이너 이미지도 풀어서 PRoot로 실행한다. 도커 데몬이 뜨지도 않고 `-r`로 경로를 바꿔 줬다고 모듈끼리 격리되는 것도 아니다.

저 경로를 고치는 데도 비용이 든다. 동영상 하나를 열어 놓고 계속 읽으면 이미 열어 둔 파일의 번호로 읽는다. 매번 경로를 고칠 일이 없다. 같은 용량이라도 사진 수천 장을 한 장씩 열어 썸네일을 만든다면 그때마다 PRoot가 끼어든다.

## 그럼 내가 짠 스프링 부트도?

ARM64 폰이라고 아무 ARM64용 JDK나 받아다 놓으면 아까 그 C 라이브러리부터 안 맞을 수 있다. Alpine에는 [aarch64용 OpenJDK 21 패키지](https://pkgs.alpinelinux.org/package/v3.22/community/aarch64/openjdk21-jdk)도 있다. 쓰는 Alpine 버전에 맞춰 JVM이 PRoot 안에서 기동하고, 애플리케이션이 요구하는 자바 버전과 네이티브 라이브러리까지 맞으면 실행 가능한 jar로 내장 톰캣을 띄워 볼 수 있겠다.

[Homedroid가 쓰는 포트 목록](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/README.md#L231-L238)을 보니 대시보드는 8800인데 웹 서버인 Caddy가 따로 8080을 쓴다. ( 하필 8080.. ) 그 서버까지 켜 놨다면 같은 주소에 톰캣을 기본 포트로 띄우다 걸리겠다.

[Jellyfin은 8096, 사진을 백업하는 Immich는 2283](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/app/src/main/assets/apps.json)이다. 둘 다 64비트 환경이 필요하고 Homedroid의 Immich에선 얼굴 인식과 스마트 검색을 꺼 놨다.

영상 끝에 나오는 [외장 하드](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/README.md#L502-L514)도 안드로이드가 인식하고 앱에 접근 권한을 준 드라이브라야 한다. 미디어 파일은 거기로 옮겨도 설정과 DB는 폰에 남는다. 외장 하드만 챙겨 놓으면 사진은 건져도 앨범을 어떻게 나눠 놨는지는 잃을 수 있겠다.

[대시보드는 기본이 HTTP다](https://github.com/sudiptacmd/homedroid/blob/9a5e609f984b836db02ff2e82b4b97d9b27e7b23/README.md#L1006-L1025). 집 밖에서도 보겠다고 공유기에서 8800을 그대로 열면 비밀번호를 걸어 놔도 전송 구간은 평문이다. 원격으로 쓴다면 비공개망에서 HTTPS로 접속하고, 새로 설치한 모듈의 첫 관리자 등록부터 마쳐 둬야 한다.

## 코어 수가 같으면

폰이나 서버나 코어 수가 같으면 초당 처리하는 요청 수도 비슷하려나 싶다가 [자바 최적화 7장](/books/optimizing-java/chapter-07-hardware-os/)에서 틀린 문제가 생각났다. 소켓을 읽다 막혀 있는 자바 스레드도 `RUNNABLE`로 찍힌다. 응답하는 데 걸린 시간을 죄다 CPU 쓴 시간으로 잡으면 파일을 기다린 시간까지 가지고 코어당 몇 건을 처리할지 계산하게 된다.

가령 사진 목록을 내려주는 API를 양쪽에 띄운다면 같은 JDK 버전과 같은 jar, 같은 사진 목록으로 예열하고 맥북에서 초당 보내는 요청 수를 똑같이 올려 볼 거다. 초당 성공한 요청 수와 응답 시간의 99번째 백분위수(p99), 오류율을 같이 본다. 같은 구간에 자바 프로세스가 쓴 CPU 시간을 전체 성공 건수로 나눠 보면 에러가 없는 구간에선 한 건에 CPU를 얼마나 썼는지도 대략 나온다.

그런데 집에서 쓰려는 건 사진 목록만 내려주는 서버가 아니다. 폰을 충전기에 꽂아 놓고 Immich에 사진을 왕창 올리면 그동안 썸네일도 만들어야 한다. 열이 나서 CPU 클럭이 내려갈 수도 있고, 자바 힙 말고도 스레드 스택에 DB까지 메모리를 쓴다. 메모리가 부족하면 [안드로이드가 백그라운드 프로세스를 종료할 수도 있다](https://developer.android.com/guide/components/activities/process-lifecycle).

한 번은 목록만 조회하고, 다음엔 같은 부하를 주면서 사진을 올려 보면 어떨까. 온도와 클럭, 프로세스별 메모리까지 같이 재면서 말이다. 사진이 다 올라가고 한참 뒤에 목록이 빨리 떠 봐야, 내가 방금 찍은 사진이 잘 올라갔나 열어 볼 때는 한창 썸네일을 만들고 있을 텐데.

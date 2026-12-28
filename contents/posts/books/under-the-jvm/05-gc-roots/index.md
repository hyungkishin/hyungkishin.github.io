---
title: "배열 두 칸을 비우면 순환 참조는 어떻게 될까"
description: "첫 번째 표를 배열에서 빼고 GC를 했더니 false가 찍혔다. 두 번째 표를 뺐을 때도 확인한 건 첫 번째 표다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - GC
  - 메모리 누수
---

`seats[0] = null;` 해 놓고 `seats[0]`을 찍어 봐야 당연히 `null`이다. 내가 방금 넣었는데. 궁금한 건 원래 그 자리에 있던 표가 어떻게 됐느냐다.

표를 두 장 같이 샀다 치자. 첫 번째 표 `a`에서도 `a.pair`로 두 번째 표를 찾을 수 있고 두 번째 표 `b`에서도 `b.pair`로 첫 번째 표를 찾을 수 있게 해 놨다.

```java
import java.lang.ref.WeakReference;

public class Tickets {
  static class Ticket {
    Ticket pair;
  }

  static Ticket[] seats =
      new Ticket[2];

  static WeakReference<Ticket>
      sell() {
    var a = new Ticket();
    var b = new Ticket();
    a.pair = b;
    b.pair = a;
    seats[0] = a;
    seats[1] = b;
    return new WeakReference<>(a);
  }

  public static void main(
      String[] args) {
    var a = sell();
    for (int i = 0;
         i < seats.length; i++) {
      seats[i] = null;
      System.gc();
      System.out.println(
          a.refersTo(null));
    }
  }
}
```

`a`를 두 군데다 써 놓고 `var`로 받아서 더 헷갈리게 생겼다. `sell`에서 만든 `a`는 `Ticket`이고 `main`에서 받은 `a`는 `WeakReference<Ticket>`이다.

`sell`에서 그냥 `return a;` 하고 GC 끝나고 나서 `a.pair`를 찍겠다고 하면 배열을 다 비우든 말든 표 두 장이 다 필요하다. 표가 없어졌나 확인하겠다고 내가 그 표를 들고 있으니.

그래서 표 대신 [약한 참조](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/WeakReference.html)를 하나 만들어서 돌려받았다. 나중에 GC가 약한 참조로만 닿을 수 있는 객체라고 판단하면 참조를 비워 준다. [`refersTo(null)`](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/Reference.html#refersTo(T))은 이렇게 비었을 때 `true`다. `i`가 0에서 1로 바뀌면 배열에서 빼는 표만 바뀐다. `println`에서는 줄곧 첫 번째 표를 확인하고 있다.

```sh
javac Tickets.java
java -XX:+UseSerialGC \
  -Xlog:gc::none Tickets
```

macOS의 Temurin 25.0.4.1에서 Serial GC로 실행했다. 힙 크기랑 걸린 시간은 생략했다.

```text
Using Serial
GC(0) Pause Full (System.gc()) ...
false
GC(1) Pause Full (System.gc()) ...
true
```

첫 번째는 `false`. `seats[0]`에 넣어 둔 걸 지웠는데도 `seats[1].pair` 하면 고스란히 나온다. 두 번째는 `true`가 나왔다.

`seats[1]`을 비웠지 `b.pair`까지 `null`로 바꿔 준 적은 없다. 아까처럼 `b.pair`로 가져오면 되는데 이번엔 `b`를 가져올 데가 없다. `b`는 `a.pair`로 가져오면 되는데 그 `a`가 지금 찾고 있는 거다.

![배열의 두 번째 칸을 비우기 전과 후. 두 표 사이의 참조는 그대로다.](./couple-seats.svg)

`sell`에서야 `a`, `b` 하면 둘 다 가져다 쓸 수 있었다. `main`에서 첫 번째 칸을 지우기도 전에 `sell`은 이미 리턴했고 그때 쓴 지역 변수도 없어졌다. 그림에 그린 [강한 참조](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/package-summary.html)만 따라가려면 이제 `Tickets`의 `static` 필드인 `seats`를 거쳐야 한다. 그림 아래쪽에선 배열까지밖에 못 간다.

만약 다른 스레드에서 미리 두 번째 표를 빼다가 나중에 출력할 거라면 얘기가 달라진다. 배열 두 칸이 다 `null`이어도 그 스레드의 스택이나 레지스터에 두 번째 표의 참조가 있으니 첫 번째 표까지 살아 있다. 자바 밖에서 [JNI의 강한 전역 참조](https://docs.oracle.com/en/java/javase/25/docs/specs/jni/design.html)로 잡아 둬도 마찬가지고. GC가 객체를 찾아갈 때 출발점으로 삼는 이런 참조들을 GC 루트라고 한다.

[『자바 최적화』 4장](/books/optimizing-java/chapter-04-gc/)에 나오는 Mark and Sweep을 위 그림에 대입하면, 배열에서 `b`로 가서 표시하고 `a`도 표시한다. 그다음 `a.pair`에서 `b`가 또 나오는데 아까 표시해 놨으니 여기서 끝이다. 여기까지가 mark다. 수집할 영역을 훑으면서 표시가 안 된 객체 자리를 다시 쓸 수 있게 하는 게 sweep이다.

예제에서 쓴 [Serial Full GC 코드](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/serial/serialFullGC.cpp#L697-L738)를 보면 mark를 하고 나서 주소부터 계산한다. 살아 있는 객체들을 한쪽으로 모으느라 옮겨 갈 주소를 구하고, 그 주소로 참조를 고쳐 놓고 옮긴다.

## 두 번째도 false가 나올 때

`true`가 찍혀도 약한 참조를 비웠다는 데까지만 알 수 있다. 그 메모리에 다른 걸 갖다 썼는지는 모른다. `false`는 바로 윗줄에 뭐가 찍혔느냐에 따라 읽기가 더 애매해진다.

```sh
java -XX:+UseSerialGC \
  -Xlog:gc::none \
  -XX:+DisableExplicitGC Tickets
```

```text
Using Serial
false
false
```

똑같이 배열 두 칸을 다 비웠다. 이번엔 [`System.gc()` 요청](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/System.html#gc())을 무시하게 했더니 아까 `false`하고 `true` 위에 한 줄씩 있던 `Pause Full`이 둘 다 없다. 두 번째 표를 빼고 나서도 GC를 안 하고 바로 찍었다. 서로 물고 있어서 못 치웠다는 얘기를 하려면 GC라도 한 번 했어야 되는데.

자주 쓰는 캐시가 Old에 있길래 [많이 읽혀서 거기로 갔다고 생각했다](/books/keyword-study/02-jvm-gc/). 그런데 위 코드에서 `seats[1].pair`를 실제로 읽은 데는 한 군데도 없다. 이 글에만 몇 번을 썼지.

캐시에 넣고 한 번도 안 꺼내 봐도 캐시가 참조를 들고 있는 한 GC 때마다 살아남는다. 그러다 Old로도 가는 거고. 쓰지도 않는 걸 거기다 계속 쌓아 놓으면 그게 메모리 누수다.

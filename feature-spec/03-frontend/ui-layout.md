# 화면 레이아웃과 초기 로딩

근거: `public/index.html`, `public/app.js:235-268`, `public/style.css`

## 화면 구성

```
┌──────────────────────────── #topbar (46px) ─────────────────────────────┐
│ 🔀 Gitdonaldo │ <레포명> · on <브랜치> · N commits │ [📂 열기][경로 입력][⟳] │
├──────────────┬──────────────────────────────────────────┬───────────────┤
│ #sidebar     │ #graphpane                               │ #detail       │
│ 230px        │ 1fr                                      │ 320px         │
│ WORKING DIR  │ [ref컬럼][그래프][제목] [작성자][날짜][해시] │ 커밋 상세     │
│ LOCAL   (n)  │  ...                                     │               │
│ REMOTE  (n)  │                                          │               │
│ TAGS    (n)  │                                          │               │
├──────────────┴──────────────────────────────────────────┴───────────────┤
│ #statusbar (24px)  <레포 경로>                               Gitdonaldo │
└─────────────────────────────────────────────────────────────────────────┘
```

| 영역 | 요소 | 내용 | 상세 명세 |
|---|---|---|---|
| 상단바 | `#topbar` | 브랜드, 레포 정보(`#repoinfo`), 폴더 열기(`#openBtn`, 데스크톱 앱만), 경로 입력(`#repoInput`), 새로고침(`#refreshBtn`) | [repo-selection](./repo-selection.md) |
| 좌측 | `#sidebar` | Working dir 상태, Local/Remote/Tags 목록 | [refs-sidebar](./refs-sidebar.md) |
| 중앙 | `#graphpane` | SVG 그래프(`#graph`) + 커밋 행(`#commitList`), 아래에 작업 영역(`#workArea`, 280px) | [commit-graph](./commit-graph.md), [working-area](./working-area.md) |
| 상단 | `#remotebar`, `#opBanner` | Fetch/Pull/Push, 진행 중 merge 등의 배너 | [git-actions](./git-actions.md) |
| 우측 | `#detail` | 선택 전 "커밋을 선택하세요", 선택 후 상세 | [commit-detail](./commit-detail.md) |
| 하단바 | `#statusbar` | 왼쪽 레포 경로(`#sbLeft`), 오른쪽 고정 문구 | — |

- 페이지 전체는 `100vh` 고정, `body`는 스크롤하지 않는다. 사이드바·그래프·상세 영역이 각자 스크롤한다.
- 3열 그리드 폭이 고정이라 좁은 화면 대응(반응형)은 없다. 데스크톱 앱 창은 최소 960×600, 기본 1320×840.
- 문서 언어 `lang="ko"`, UI 문구는 한국어와 영어 섹션 제목을 섞어 쓴다.

## 초기 로딩 `load()`

페이지 로드 직후 한 번, 새로고침 버튼과 경로 입력 Enter 때마다 실행한다.

0. 데스크톱 앱이고 지정된 레포가 없으면 안내 문구만 보이고 끝낸다 ([repo-selection](./repo-selection.md#레포를-아직-고르지-않았을-때)).
1. API 7개 병렬 호출: `/api/repo`, `/api/refs`, `/api/commits?limit=400`, `/api/status`, `/api/ahead-behind`, `/api/op-state`, `/api/stashes`. 쓰기 작업이 성공할 때마다 이 과정을 다시 돈다.
2. `repo.error`가 있으면 에러 처리로 넘어간다.
3. 클라이언트 상태(`state.repo`, `state.refs`, `state.commits`) 갱신
4. 상단 `#repoinfo`: `<b>이름</b> · on <b>브랜치</b> · N commits loaded`
5. 입력창 값을 서버가 알려준 레포 최상위 경로로 바꾼다.
6. Working dir 상태 표시 ([refs-sidebar](./refs-sidebar.md))
7. `layout()` → `drawGraph()` → `renderList()` → `renderRefs()`
8. 하단 `#sbLeft`에 레포 경로
9. 탭 이름·경로를 갱신하고 탭 목록을 저장한다 ([repo-tabs](./repo-tabs.md)). 다른 탭이 같은 레포를 이미 열고 있으면 이 탭을 닫고 그 탭으로 옮긴다.

### 에러 시

- `#repoinfo`에 에러 메시지를 빨간색(`.error`, `#f0768b`)으로 표시. CSP 때문에 인라인 `style` 속성 대신 클래스를 쓴다.
- 커밋 목록과 그래프를 비운다.
- 사이드바(브랜치·태그·stash), 상세 패널, 작업 영역도 비우고 원격 바를 숨긴다.

## 클라이언트 상태

`public/app.js:11`

| 키 | 의미 |
|---|---|
| `repo` | 마지막 `/api/repo` 응답 |
| `commits` | 마지막 커밋 목록 |
| `refs` | 마지막 ref 목록 |
| `selected` | 선택한 커밋 해시 |
| `repoPath` | 입력창으로 지정한 레포 경로(없으면 `undefined`) |

프레임워크 없이 DOM을 직접 조작한다. 상태가 바뀌면 해당 영역을 통째로 다시 그린다.

## 스크롤바

모든 스크롤 영역의 스크롤바는 평소 거의 투명(썸 7% 불투명)하다. 그 영역에 마우스를 올리거나 스크롤하는 동안(`.scrolling`, 마지막 스크롤 후 0.9초) 32%로 보이고, 썸 위에 올리면 55%로 진해진다. 트랙은 항상 투명하다. `::-webkit-scrollbar`를 지원하지 않는 브라우저는 `scrollbar-width: thin`으로 대체한다.

## 패널 크기 조절

패널 경계를 드래그해 크기를 바꾼다. 경계에 마우스를 올리면 파란 선(6px 히트 영역)이 보이고, 더블클릭하면 기본값으로 돌아간다. 크기는 `localStorage`(`gitdonaldo.panes`)에 viewer별로 저장한다.

| 경계 | CSS 변수 | 기본 | 범위 |
|---|---|---|---|
| 사이드바 ↔ 그래프 | `--sidebar-w` | min(230px, 22vw) | 150 ~ min(520, 그래프 최소 320px 확보) |
| 그래프 ↔ 커밋 상세 | `--detail-w` | min(320px, 28vw) | 200 ~ min(720, 그래프 최소 320px 확보) |
| 브랜치/태그 컬럼 ↔ 그래프 | `--refcol-w` | 168px | 60 ~ 420 |
| 그래프 ↔ 변경 사항(높이) | `--work-h` | 280px | 120 ~ 그래프 영역 높이 − 80 |
| Unstaged ↔ Staged | `--wa-left-w` | 반반 | 150 ~ 나머지 열 150px 확보 |
| Staged ↔ 커밋 입력 | `--wa-commit-w` | min(300px, 40%) | 180 ~ 나머지 열 150px 확보 |

경계 요소(`.splitter`)는 폭·높이 0인 grid/flex 항목이고, `::after`로 앞뒤 3px씩 히트 영역을 만든다. 드래그는 pointer capture로 처리하며 드래그 중에는 텍스트 선택을 막는다.

### 좁은 창 (최소 폭 960px)

- 파일 열(Unstaged/Staged)은 150px 아래로 줄지 않고, 커밋 입력 열이 먼저 180px까지 줄어든다. 그래도 모자라면 작업 영역이 가로 스크롤된다. 파일 이름은 최소 48px을 유지한다.
- 그래프 영역 폭이 760px 이하면 작성자, 560px 이하면 날짜 열을 숨기고, 커밋 제목은 최소 120px을 유지한다.

# API 엔드포인트

읽기 엔드포인트다. 공통 규약은 [api-conventions.md](./api-conventions.md), 쓰기는 [api-write.md](./api-write.md). 내부 git 명령과 파싱은 [git-engine.md](../01-backend/git-engine.md).

| 엔드포인트 | 설명 | 레포 검사 | 프론트 사용 |
|---|---|---|---|
| `GET /api/health` | 서버 생존 확인 | 안 함 | 안 씀 |
| `GET /api/repo` | 레포 이름, 경로, 현재 브랜치, HEAD | 함 | 초기 로딩 |
| `GET /api/refs` | 로컬·원격 브랜치, 태그 | 함 | 초기 로딩 |
| `GET /api/commits` | 커밋 목록(그래프용) | 함 | 초기 로딩 (`limit=400`) |
| `GET /api/status` | 작업 트리 변경 상태 | 함 | 초기 로딩 |
| `GET /api/commit` | 커밋 하나의 상세 | 함 | 커밋 행 클릭, amend 메시지 채우기 |
| `GET /api/ahead-behind` | upstream 대비 ahead/behind | 함 | 초기 로딩(원격 바 배지) |
| `GET /api/op-state` | 진행 중 작업과 충돌 파일 | 함 | 초기 로딩(작업 배너) |
| `GET /api/stashes` | stash 목록 | 함 | 초기 로딩(사이드바) |
| `GET /api/remotes` | 원격 이름 목록 | 함 | 안 씀 |
| `GET /api/snapshot` | repo·status·refs·opState·aheadBehind·stashes 묶음(쓰기 응답과 같은 형태) | 함 | 안 씀 |

---

## GET /api/health

서버가 떠 있는지 확인한다. `repo`가 잘못돼도 200이다.

**응답 200**
```json
{ "ok": true }
```

---

## GET /api/repo

**응답 200**
```json
{
  "path": "/home/user/Gitdonaldo",
  "name": "Gitdonaldo",
  "currentBranch": "main",
  "head": "f042d13c389aba6c48ee07d9cb01b86995f69266"
}
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `path` | string | 작업 트리 최상위 경로. 조회 실패 시 요청한 `repo` 값 |
| `name` | string | `path`의 마지막 디렉터리 이름 |
| `currentBranch` | string | 현재 브랜치 약칭(`symbolic-ref`). 커밋 전 브랜치도 이름이 나온다. detached HEAD면 `"(detached)"` |
| `head` | string \| null | HEAD 커밋 해시. 커밋이 없으면 `null` |

---

## GET /api/refs

**응답 200** — 배열. git `for-each-ref` 정렬(refname 사전순)을 따른다.
```json
[
  { "oid": "f042d13c…", "refname": "refs/heads/main", "short": "main", "type": "local", "isHead": true },
  { "oid": "f042d13c…", "refname": "refs/remotes/origin/main", "short": "origin/main", "type": "remote", "isHead": false },
  { "oid": "9a1b2c3d…", "refname": "refs/tags/v0.1.0", "short": "v0.1.0", "type": "tag", "isHead": false }
]
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `oid` | string | ref가 가리키는 객체 해시. 주석 태그는 태그 객체 해시 |
| `refname` | string | 전체 ref 이름 |
| `short` | string | 축약 이름 |
| `type` | `"local"` \| `"remote"` \| `"tag"` | ref 종류 |
| `isHead` | boolean | 현재 체크아웃된 로컬 브랜치면 `true` |
| `target` | string? | 주석 태그일 때만: 태그가 가리키는 커밋 해시(peel). 화면은 `target \|\| oid`로 커밋에 붙인다 |
| `upstream` | string? | 로컬 브랜치의 upstream 약칭(있을 때만) |

조회 실패 시 빈 배열 `[]` (에러 아님).

---

## GET /api/commits

**쿼리**

| 이름 | 기본값 | 범위 | 설명 |
|---|---|---|---|
| `limit` | 300 | 최대 2000 | 가져올 커밋 수. 숫자가 아니거나 0이면 300, 2000을 넘으면 2000 |
| `hide` | 없음 | 여러 번, 최대 1000개 | 그래프 시작점에서 뺄 ref. 전체 이름(`refs/heads/x`) 또는 폴더(`refs/heads/dir/*`, 하위 폴더 포함). 형식이 다르면 400 `BAD_HIDE` |

stash 커밋(`refs/stash`)은 항상 빼고, 대신 각 stash의 `base` 커밋을 시작점에 넣는다(브랜치가 지워져도 stash 위치가 남는다. 숨긴 브랜치에 있는 `base`는 함께 숨는다). `hide`가 없으면 `git log --all`, 있으면 `--exclude=<hide>… --glob=refs/*`에 HEAD가 detached일 때만 `HEAD`를 더해 걷는다. 숨긴 ref에서만 닿는 커밋이 빠진다.

**응답 200** — 배열. 자식이 부모보다 먼저 나오는 순서(그 안에서 커밋 날짜 내림차순).
```json
[
  {
    "hash": "f042d13c389aba6c48ee07d9cb01b86995f69266",
    "parents": [],
    "author": "Jane Doe",
    "email": "jane@example.com",
    "date": "2026-11-18T10:23:56+09:00",
    "subject": "feat: Gitdonaldo — minimal read-only git client"
  }
]
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `hash` | string | 커밋 해시 |
| `parents` | string[] | 부모 해시. 루트는 `[]`, 머지는 2개 이상 |
| `author` / `email` | string | 작성자 이름·이메일 |
| `date` | string | 작성자 날짜(ISO 8601) |
| `subject` | string | 커밋 메시지 첫 줄 |

커밋이 없는 저장소는 빈 배열 `[]`.

---

## GET /api/status

**응답 200**
```json
{
  "branchLine": "main...origin/main [ahead 1]",
  "files": [
    { "xy": " M", "path": "server.js", "staged": false, "unstaged": true, "untracked": false, "conflicted": false },
    { "xy": "R ", "path": "new.md", "origPath": "old.md", "staged": true, "unstaged": false, "untracked": false, "conflicted": false },
    { "xy": "??", "path": "feature-spec/a.md", "staged": false, "unstaged": true, "untracked": true, "conflicted": false }
  ],
  "count": 2
}
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `branchLine` | string | `git status -b`의 브랜치 줄에서 `## `를 뗀 값 |
| `files[].xy` | string | porcelain v1 2글자 상태 코드(인덱스, 작업 트리) |
| `files[].path` | string | 경로(따옴표 없는 원래 이름, `-z` 파싱). 이름 변경은 새 경로. 추적 안 하는 디렉터리는 파일 단위로 나온다 |
| `files[].origPath` | string? | 이름 변경·복사의 원래 경로 |
| `files[].staged` / `unstaged` | boolean | 인덱스에 변경 있음 / 작업 트리에 변경 있음(새 파일·충돌 포함). 둘 다 참일 수 있다 |
| `files[].untracked` / `conflicted` | boolean | `??` / 충돌 상태(`UU`, `AA`, `DU` 등) |
| `count` | number | `files` 길이 |

조회 실패 시 `{ "branchLine": "", "files": [], "count": 0 }`.

---

## GET /api/commit

**쿼리**

| 이름 | 필수 | 설명 |
|---|---|---|
| `hash` | 예 | 커밋 해시. 16진수 4~40자 |

**응답 200**
```json
{
  "hash": "f042d13c389aba6c48ee07d9cb01b86995f69266",
  "parents": [],
  "author": "Jane Doe",
  "email": "jane@example.com",
  "authorDate": "2026-11-18T10:23:56+09:00",
  "committer": "Jane Doe",
  "commitDate": "2026-11-18T10:23:56+09:00",
  "subject": "feat: Gitdonaldo — minimal read-only git client",
  "body": "Zero-dependency git client web app ...",
  "stat": " README.md | 36 ++++\n server.js | 164 ++++++\n 2 files changed, 200 insertions(+)"
}
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `hash`, `parents` | | `/api/commits`와 같음 |
| `author`, `email`, `authorDate` | string | 작성자 정보 |
| `committer`, `commitDate` | string | 커미터 정보 |
| `subject` | string | 제목 |
| `body` | string | 본문(제목 제외). 없으면 `""` |
| `stat` | string | `git show --stat` 출력(요약 줄 제외), 사람이 읽는 텍스트 |

**에러**

| 조건 | 코드 | 본문 |
|---|---|---|
| `hash` 누락·형식 오류 | 400 | `{ "error": "bad hash", "code": "BAD_REQUEST" }` |
| 커밋 없음·모호한 짧은 해시 | 500 | `{ "error": "...", "code": "GIT_FAILED", "stderr": "fatal: ..." }` |

---

## GET /api/ahead-behind

```json
{ "ahead": 1, "behind": 0, "upstream": "origin/main" }
```
upstream이 없으면 `{ "ahead": 0, "behind": 0, "noUpstream": true }`. 명령: `rev-list --left-right --count HEAD...@{u}`.

## GET /api/op-state

```json
{ "op": "merge", "conflicts": ["a.txt"] }
```
`op`: `null` | `"merge"` | `"revert"` | `"cherry-pick"` | `"rebase"` (git 디렉터리의 `MERGE_HEAD` 등으로 판별). `conflicts`: `diff --name-only --diff-filter=U`.

## GET /api/stashes

```json
[{ "index": 0, "ref": "stash@{0}", "hash": "…", "message": "On main: wip", "date": "2026-11-19T10:00:00+09:00", "base": "…", "untracked": null }]
```
`base`: stash를 만든 시점의 HEAD 커밋. `untracked`: 새 파일을 담은 커밋(없으면 `null`).

## GET /api/stash-files

`?hash=<stash 해시>`. `/api/stashes` 항목에 `files: [{ code, path, origPath?, untracked }]`를 더해 준다. `code`는 `A`/`M`/`D`/`R` 등. 목록에 없는 해시는 400.

## GET /api/diff

파일 하나의 패치. 응답 `{ patch, truncated }`(약 300KB에서 자름).

| 쿼리 | 설명 |
|---|---|
| `path` | 필수. 레포 최상위 기준 경로 |
| `orig` | 이름 변경의 원래 경로 |
| `staged=1` | HEAD → 인덱스 |
| `untracked=1` | 새 파일. git이 이 레포의 추적 안 하는 파일로 나열하는 경로만 읽는다. 그 밖(그 사이 지워졌거나 스테이징된 파일 포함)은 빈 `patch`와 `gone: true` |
| `stash=<해시>` | 그 stash의 변경. 새 파일 부분은 `untracked=1`과 함께 |
| (없음) | 인덱스 → 작업 트리 |

## GET /api/remotes

`["origin"]`

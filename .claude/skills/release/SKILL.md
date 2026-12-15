---
name: release
description: Gitdonaldo 버전 올리기와 릴리스 태그(v*) 작업 절차. "릴리스", "배포", "버전 올려", "태그 달아", "v0.x.0", "dmg 올려", "tag does not match package.json version" 같은 요청이나 오류에 쓴다. 태그를 만들거나 push하기 전에 반드시 이 순서를 따른다.
---

# Gitdonaldo 릴리스

`v*` 태그를 push하면 CI(`.github/workflows/ci.yml`)가 `unit` → `mac` → `release` 순서로 돈다.
`release` 잡은 **태그 커밋의 `package.json` 버전이 태그 이름과 같은지** 확인하고, 다르면
`tag vX does not match package.json version vY`로 실패한다. 이 확인은 mac 빌드가 끝난 뒤에야
돌기 때문에, 틀린 태그는 몇 분 뒤에야 드러난다. 그래서 아래 순서를 지킨다.

## 절대 규칙

1. **버전 커밋이 먼저, 태그는 나중.** 버전을 올린 커밋이 `master`에 들어간 것을 확인한 뒤에만 태그를 단다.
2. **태그 push 전에 태그 커밋의 버전을 직접 확인한다**(아래 "태그 달기" 3단계).
3. **태그는 하나씩 push한다.** `git push origin --tags`는 쓰지 않는다.
4. **이미 push된 태그를 옮기는 일(삭제 후 다시 달기)은 사용자 확인을 받고 한다.**

## 1. 다음 버전 정하기 (SemVer)

마지막 태그 이후 커밋을 본다.

```bash
git fetch origin master --tags
git describe --tags --abbrev=0 origin/master
git log --oneline "$(git describe --tags --abbrev=0 origin/master)"..origin/master
```

- `feat:` 커밋이 있으면 minor (0.3.0 → 0.4.0)
- `fix:`·`chore:`·문서만 있으면 patch (0.4.0 → 0.4.1)
- 호환이 깨지는 변경(`!`, `BREAKING CHANGE`)이면 major. 1.0 전이라도 사용자에게 먼저 묻는다.

애매하면 제안한 버전을 사용자에게 확인받는다.

## 2. 버전 올리기 (커밋 `chore: release X.Y.Z`)

`master` 최신에서 시작해, 아래 **다섯 파일을 한 커밋에** 바꾼다. 지난 릴리스 커밋(`git show --stat <이전 release 커밋>`)과 같은 파일 목록인지 비교한다.

```bash
npm version X.Y.Z --no-git-tag-version          # package.json, package-lock.json(두 곳)
sed -i 's/v<이전>/vX.Y.Z/g' README.md feature-spec/README.md feature-spec/00-overview/packaging.md
git diff --stat                                 # 5 files, 7 insertions/7 deletions 정도
grep -rn "v<이전>" README.md feature-spec/README.md feature-spec/00-overview/packaging.md   # 남은 것 없어야 함
npm test
git commit -am "chore: release X.Y.Z"
```

- `sed`는 이전 버전 문자열만 바꾼다. 변경 이력처럼 이전 버전을 일부러 남긴 곳이 생기면 diff를 보고 되돌린다.
- 이 커밋을 `master`에 넣는다. 기본은 PR이고, 사용자가 "master에 바로 올려"라고 했을 때만 직접 push한다.

## 3. 태그 달기

```bash
git fetch origin master --tags
git log --oneline -1 origin/master                         # chore: release X.Y.Z 인지 확인
git show origin/master:package.json | grep '"version"'     # "X.Y.Z" 인지 확인
git ls-remote --tags origin vX.Y.Z                         # 비어 있어야 함(이미 있으면 아래 "잘못 단 태그")
git tag vX.Y.Z origin/master
test "v$(git show vX.Y.Z:package.json | node -pe 'JSON.parse(require("fs").readFileSync(0)).version')" = vX.Y.Z && echo OK
git push origin vX.Y.Z
```

- 이 레포 태그는 가벼운 태그다(`git tag vX.Y.Z`). 주석 태그를 쓰지 않는다.
- 마지막 `test`가 `OK`를 찍지 않으면 push하지 않는다.

## 4. CI와 Release 확인

```bash
gh api "repos/sulmoJ/Gitdonaldo/actions/runs?per_page=5" \
  --jq '.workflow_runs[]|[.id,.head_branch,.head_sha[0:7],.status,.conclusion]|@tsv'
gh api repos/sulmoJ/Gitdonaldo/actions/runs/<run_id>/jobs --jq '.jobs[]|[.name,.conclusion]|@tsv'
gh api repos/sulmoJ/Gitdonaldo/releases/tags/vX.Y.Z \
  --jq '[.html_url,.draft,(.assets|map(.name)|join(", "))]|@tsv'
```

끝난 기준: 태그 run의 세 잡(`Unit tests (Linux)`, `macOS build + E2E`, `GitHub Release`)이 모두 success,
Release에 `Gitdonaldo-X.Y.Z-arm64.dmg`와 `Gitdonaldo-X.Y.Z-x64.dmg` 두 개가 붙어 있음.
기다릴 때는 foreground `sleep` 대신 백그라운드 폴링으로 run이 `completed`가 될 때까지 본다.

## 잘못 단 태그 바로잡기

예: 버전을 올리기 전 커밋에 `vX.Y.Z`를 달아 `release` 잡이 실패한 경우.

1. Release가 생겼는지 본다: `gh api repos/sulmoJ/Gitdonaldo/releases/tags/vX.Y.Z`. 404면 지울 Release가 없다. 있으면 사용자에게 GitHub에서 그 Release를 먼저 지워 달라고 한다.
2. 위 2단계로 버전 커밋을 `master`에 넣는다.
3. **사용자 확인을 받은 뒤** 원격 태그를 지우고 다시 단다.
   ```bash
   git push origin --delete vX.Y.Z
   git tag -f vX.Y.Z origin/master
   git push origin vX.Y.Z
   ```
4. 4단계로 CI를 확인한다.

**클라우드 세션 주의:** 이 세션의 git 프록시는 원격 ref 삭제를 HTTP 403으로 막는다
(`git push origin --delete`가 "Everything up-to-date"나 403으로 끝나고 태그가 그대로 남는다).
`git ls-remote --tags origin vX.Y.Z`로 실제로 지워졌는지 반드시 확인하고, 막혔으면 API 등으로
우회하지 말고 위 명령어를 사용자에게 로컬에서 실행해 달라고 한다(또는 GitHub 웹 Tags 화면에서 삭제).
사용자가 "지웠다"고 해도 `git ls-remote`로 원격 상태를 다시 확인한다. 로컬 태그만 지운 경우가 있다.

## 참고

- PR에서 도는 CI는 electron-builder가 서명을 건너뛰므로 `ci.yml`의 dmg 빌드 단계에
  `CSC_FOR_PULL_REQUEST: 'true'`가 있어야 `codesign --verify`가 통과한다. 지우지 않는다.
- 자세한 패키징·CI 설명: `feature-spec/00-overview/packaging.md`.

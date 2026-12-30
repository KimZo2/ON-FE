# ON-FE 작업 하네스

**이슈 → 워크트리·브랜치 → 구현 → 테스트 → 독립 코드 리뷰와 재검증 → PM 최종 통합 검증 → 커밋 → 푸시와 PR** 순서를 따른다. 조사와 리뷰는 바로 진행한다. 구현 전에는 열린 이슈와 해당 브랜치를 확인한다. BDD 시나리오나 별도 기획서 작성을 요구하지 않는다.

## 0. 지침 적용과 역할 분담 (D-061)

- **단일 지침 파일(`AGENTS.md`)**: Antigravity(CLI `agy`·App·IDE·확장)는 작업 디렉터리에서 Git 저장소 루트(`.git`)까지 올라가며 `AGENTS.md`와 `GEMINI.md`를 YAML 프론트매터 없이 상시 규칙(`always_on`)으로 자동 로드한다. Antigravity는 발견한 규칙을 대체하지 않고 누적 적용하므로 중복 주입과 드리프트를 막기 위해 `GEMINI.md`를 별도로 복제하지 않고 저장소 루트 `AGENTS.md`를 단일 기준으로 유지한다(단일 파일 24 KB, 전체 상시 규칙 20,000토큰 제한 준수). 탐색은 `.git` 루트에서 멈춰 Orca 워크트리에서는 상위 폴더의 `AGENTS.md`가 자동 주입되지 않으므로 협업·리뷰 규칙을 이 파일에 함께 관리한다. 파일 경로별 조건부 규칙이 필요할 때만 `.agents/rules/*.md`에 유효한 YAML 프론트매터(`trigger: glob` 또는 `model_decision`, `description`)를 붙여 추가한다(`manual` `@` 멘션은 Antigravity CLI 미지원).
- **역할 분리**:
  - **GPT (PM)**: 기획·설계·이슈 관리·연동 계약 정리·작업 분배·최종 통합 시험과 기록을 맡는다. 애플리케이션 코드를 작성하거나 직접 코드 리뷰하지 않는다.
  - **Gemini (FE 구현 담당)**: 이슈별 독립 Orca 워크트리에서 FE 구현·개별 시험·하네스 `test`를 수행하고, 독립 리뷰와 PM 최종 검증을 통과한 뒤 허용된 범위에서 `commit`·`pr` 검사와 커밋·푸시·develop PR을 진행한다.
  - **별도 Gemini 세션 (FE 독립 리뷰어)**: 구현자와 다른 세션에서 파일 수정 없이 이슈 요구사항, 전체 변경분과 실패 경로를 검토하고 판정한다.
- **우선순위**: 사용자의 명시적 지시는 이 문서의 역할·모델 규정보다 우선한다.

## 1. 이슈부터 확인한다

- 현재 저장소의 기존 이슈와 PR, `git status`를 살펴본다. 맞는 이슈가 있으면 재사용한다. BE와 FE를 함께 수정하면 각각 이슈를 만들고 본문 또는 코멘트에서 상호 연결한다.
- [`.github/ISSUE_TEMPLATE`](./.github/ISSUE_TEMPLATE) 중 맞는 양식을 선택한다. 제목은 `tag: 한 줄 설명`으로 쓴다. 현재 동작, 기대하는 결과, 변경 범위와 검증 가능한 완료 조건을 적는다. 버그에는 재현 순서를 넣는다.
- `gh label list`에 있는 라벨만 사용한다. 본문은 UTF-8 파일로 준비하고 `gh issue create --title '태그: 설명' --body-file 경로`로 등록한다. 번호와 URL을 기록한다. 이슈 등록만 요청받으면 여기서 마친다.

## 2. 이슈별 Orca 워크트리와 브랜치에서 코드를 작성한다

```sh
git fetch origin develop
git switch --no-track -c feat/42 origin/develop
python3 tools/harness.py issue
```

- 이슈마다 분리된 Orca 워크트리를 사용하고, 최신 `origin/develop`에서 `tag/이슈번호` 브랜치를 만든다. 예시의 `42`는 해당 저장소의 실제 이슈 번호로 바꾼다.
- 태그는 `feat fix refactor test docs chore design style perf build ci revert` 중 고른다. `main`, `develop`에 직접 커밋하지 않는다.
- 작업 시작 시 저장소 루트에서 `python3 tools/harness.py issue`를 실행한다. 해당 이슈 범위에서만 구현하고 기존 작업을 보존하며 이슈 밖의 수정은 별도로 관리한다.
- 한 저장소의 모든 워크트리는 `git stash`를 공유하므로 임시 보관에 `git stash`를 사용하지 않고 별도 워크트리나 WIP 커밋을 사용한다.

## 3. FE 검증과 하네스 test를 실행한다

- 변경한 동작을 먼저 재현하고 **정상 경로와 실패·오류 경로**를 모두 확인한다.
- FE 앱 코드를 변경한 경우 `on-fe`에서 잠금 파일이 있으면 `npm ci`로 설치하고 `npm test`(Node 테스트)와 `npm run build`(Next.js 프로덕션 빌드)를 실행한다.
- **FE 필수 확인 기준**: 입력과 화면 상태, **접근성**(키보드 조작·포커스 복귀·명확한 오류 안내), **모바일**(예: 390×844 터치 조작·화면 회전), 로딩·오류·재시도·복귀, 구독·타이머·이벤트 정리와 중복 요청 방지, 기존 기능 **회귀 시험**을 확인한다. 화면이나 입력 변경, 실시간 연동은 브라우저에서 직접 확인하고 민감정보를 가린 전후 자료를 첨부한다. 로컬 실행과 기능별 확인 절차는 [`on-fe/LOCAL.md`](./on-fe/LOCAL.md)를 참고한다.
- 관련 파일만 `git add 경로`로 스테이징하고 `git diff --cached`에서 변경 범위와 비밀값·개인정보·로컬 개인 경로 포함 여부를 직접 검토한다. 다른 작업이 섞이면 독립된 worktree를 사용한다.
- 저장소 루트에서 `python3 tools/harness.py test`와 `git write-tree`를 실행한다. [`tools/harness.py`](./tools/harness.py)는 현재 이슈, 파일 경로, 공백과 변경 범위에 맞는 검사를 확인하고 통과한 Git 트리를 워크트리별 로컬 Git 디렉터리에 기록한다. 파일이 바뀌면 반드시 다시 실행한다.
- 문서만 바꾼 경우 지침 충돌·내용·링크를 확인한다. 하네스(`tools/`) 변경 시 `python3 -B -m unittest discover -s tools`로 규칙을 시험한다.
- 필요한 테스트가 실패하거나 빠지면 커밋과 PR을 보류한다. 실행한 명령과 실제 결과, 미확인 범위를 기록한다.

## 4. 독립 코드 리뷰와 PM 최종 검증을 거친다

- **구현자 요약 보고와 수정 중단**: 구현 담당은 `python3 tools/harness.py test` 통과 후 추가 수정을 멈추고 독립 리뷰와 PM 최종 검증을 기다린다. 전체 코드나 정상 로그 대신 아래 항목을 요약 보고한다.
  - 이슈·기준 커밋, 검증한 스테이징 트리(`git write-tree`), 변경 파일, 실행한 테스트·하네스 결과, 실제 모델·추론 수준·사용량(확인 불가 시 미측정), 재작업 횟수, 미확인 범위와 남은 위험
- **별도 Gemini 독립 리뷰**: 구현자와 다른 Gemini 세션이 파일 수정 없이 같은 워크트리에서 `git status --short`, `git diff --cached`, `git diff "$(git merge-base origin/develop HEAD)" "$(git write-tree)"`로 기존 커밋과 이번 변경을 함께 검토한다.
  - 이슈 요구사항·완료 조건, 입력과 화면 상태, 모바일·키보드·접근성, 로딩·오류·복귀, 구독·타이머 정리와 중복 요청, 회귀 가능성, 오류·경계 조건, 누락 테스트를 실제 코드와 대조한다.
  - 보고에는 검증 트리 ID, 판정(`수정 필요` 또는 `통과`), 차단 사유(파일·행, 재현 조건, 기대/실제 결과, 영향, 필요한 테스트), 선택 개선점(차단과 구분), 확인 범위와 남은 위험, 실제 모델·사용량(없으면 미측정)을 포함한다.
  - 정확성·권한·데이터 손실·필수 테스트 누락 등 차단 사유가 있으면 구현 담당이 수정한 뒤 테스트·하네스 `test` 재검증과 별도 세션 재리뷰를 반복한다.
- **PM 최종 통합 검증**: GPT PM은 요약 보고와 검증 트리를 대조하고, BE·FE 연동 변경이면 두 검증본으로 HTTP·STOMP 계약과 실제 연동·실패 경로를 시험한다. 내용이 바뀌면 영향받은 검사와 독립 리뷰를 반복한다.
- 독립 리뷰와 PM 최종 검증이 모두 통과할 때까지 커밋·푸시·PR을 보류한다.

## 5. 커밋하고 develop PR을 만든다

```sh
title='[#42]; feat: 자습실의 빈자리 표시'
python3 tools/harness.py commit "$title"
git commit -m "$title"
python3 tools/harness.py pr --base develop --title "$title" --body-file /tmp/on-pr-42.md
git push -u origin feat/42
gh pr create --base develop --head feat/42 --title "$title" --body-file /tmp/on-pr-42.md
```

- 커밋 한 개에 목적 하나를 담는다. 제목은 위 형식으로 쓰고 PR 태그는 브랜치와 맞춘다. 커밋 전 스테이징 트리와 PR 반영 후 트리가 독립 리뷰·최종 검증을 통과한 트리와 일치하는지 확인하고, `git log origin/develop..HEAD`와 `git diff origin/develop...HEAD`로 전체 변경을 검토한다.
- [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md)의 요약, 관련 이슈, 변경 내용, 검증 결과, 남은 사항을 채운다. `## 검증 결과` 바로 아래에 `- [x] 실행한 검사와 실제 결과`를 적는다. 확인하지 않은 항목은 체크하지 않는다. 독립 리뷰에서 확인·수정한 내용, 검증 트리 ID와 미확인 범위를 함께 기록한다. 기본 브랜치 `develop`에서 완료되는 작업은 `Closes #42`, 일부만 해결하면 `Refs #42`를 쓰고 연관 BE 이슈는 전체 URL로 연결한다. 배포는 [`CONTRIBUTING.md`](./CONTRIBUTING.md)를 따르며 이전 팀의 `main` 자동 배포는 사용하지 않는다.
- PR 이후 리뷰 반영도 같은 이슈 브랜치에서 테스트·하네스 `test`·독립 재리뷰부터 반복한다. 기존 PR을 갱신하고 병합 후 실제 이슈 종료 여부를 확인한다. 종료되지 않은 이슈는 완료 조건을 확인한 뒤 권한 범위 안에서 닫는다.
- 위 명령은 예시다. 하네스는 검사만 수행한다. 이슈 게시, 커밋, 푸시, PR은 사용자가 허용한 범위에서만 직접 실행한다. 이미 승인한 범위는 반복 확인하지 않는다. 강제 푸시와 검사 우회를 금지한다. 병합·배포는 별도 요청이 필요하다. 마지막에는 이슈·커밋·PR 링크와 검증 결과를 전달한다.

실행에는 저장소 루트, Python 3.9 이상, Git, 인증된 GitHub CLI와 `origin/develop`이 필요하다. 하네스는 Git 훅을 설치하지 않는다. 세부 규칙과 검증 명령은 이 저장소 안에서 관리한다.

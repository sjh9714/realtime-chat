# Realtime Chat

> 초대받은 팀원이 이전 논의를 읽고 함께 대화를 이어가는 그룹 채팅 서비스

Realtime Chat은 소규모 스터디와 프로젝트팀을 위한 개인 프로젝트입니다. 그룹 생성부터 초대, 메시지 송수신, 기록 조회, 구성원 관리와 퇴장까지 브라우저에서 사용할 수 있습니다. 기존 일대일 대화도 유지합니다.

## 어떤 서비스를 만들었나요?

늦게 합류한 팀원도 지난 논의를 읽을 수 있고, 연결이 끊긴 사람은 저장된 대화로 돌아올 수 있어야 합니다. 초대한 사람만 참여하며, 퇴장하거나 내보내진 사람은 이후 대화와 기록에 접근할 수 없습니다.

## 대화 흐름

1. 계정을 만들고 그룹 이름을 정합니다. 생성자가 방장입니다.
2. 방장이 초대 링크를 발급하고 팀원에게 공유합니다.
3. 팀원은 로그인 후 기록 공개 범위를 확인하고 참여합니다.
4. 메시지를 나누고 전송 상태와 이전 대화를 확인합니다.
5. 방장은 초대와 구성원을 관리합니다. 방장을 넘기고 나가거나, 마지막 구성원이 나가 그룹을 종료합니다.

## 화면과 주요 기능

![Realtime Chat에서 초대한 팀원과 대화하는 화면](docs/assets/screens/demo-desktop.png)

로컬 실제 API를 사용하는 화면입니다. **서버 저장 완료**는 DB에 기록됐다는 뜻이며 상대방의 수신·읽음 확인이 아닙니다.

| 기능 | 사용자가 할 수 있는 일 |
|---|---|
| 그룹과 초대 | 그룹을 만들고 7일간 유효한 초대로 참여합니다. 방장은 링크를 폐기·재발급합니다. |
| 메시지 | 실시간으로 대화하고 저장 상태를 확인합니다. 불확실한 전송은 조회하거나 같은 요청으로 다시 보냅니다. |
| 대화 기록 | 참여 전 대화도 읽고 이전 페이지를 불러옵니다. 재연결·탭 복귀 시 놓친 기록을 보충합니다. |
| 구성원 관리 | 방장 이전, 내보내기, 퇴장을 처리합니다. 마지막 구성원이 나가면 그룹이 종료됩니다. |

<details>
<summary>모바일 그룹 관리</summary>

<img src="docs/assets/screens/group-management-mobile.png" alt="방장이 초대와 구성원을 관리하는 모바일 화면" width="320" />

</details>

## 현재 범위

텍스트 그룹 채팅과 이전 기록을 제공합니다. 이미지·파일, 검색, 상대방별 읽음, 공개방은 첫 버전에 포함하지 않습니다. 단일 서버의 로컬 검증이며 실제 이용자 수요나 운영 규모를 확인한 서비스는 아닙니다.

## 로컬에서 실행하기

Python 3와 Docker가 필요합니다.

```sh
python3 scripts/init-service-env.py
docker compose --env-file .env.service -p chat-service -f compose.service.yml up -d --build --wait
```

`http://localhost:4178`을 별도 브라우저나 시크릿 창 두 개에서 열고 계정을 만듭니다. 한 계정이 만든 그룹의 초대 링크로 다른 계정이 참여합니다. API는 `http://localhost:18083`입니다. 생성한 `.env.service`는 Git에 올리지 않으며 기존 파일은 덮어쓰지 않습니다.

```sh
# 종료하되 대화 데이터 보존
docker compose --env-file .env.service -p chat-service -f compose.service.yml stop
```

## 사용 기술

| 영역 | 기술 |
|---|---|
| 웹 | React · TypeScript · Vite |
| API·실시간 통신 | Java 21 · Spring Boot · Spring MVC · JPA · WebSocket/STOMP |
| 데이터·실행 | PostgreSQL · Docker Compose |

## 개발 자료

[서비스와 코드 안내](docs/SERVICE_GUIDE.md) · [검증 기록](docs/VERIFICATION.md) · [과거 분산 처리 실험](docs/ARCHITECTURE.md) · [이미지 출처](docs/assets/README.md)

개인 프로젝트로 AI 지원 구현과 로컬 검증을 진행했습니다. 기술 선택과 실험 기록은 개발 문서에서 설명합니다.

# AGENTS.md

## 프로젝트
빌드 없는 정적 HTML/CSS/JS(`index.html`, `app.js`, `style.css`) 

로컬 실행:
```
python -m http.server 8000
```
→ http://localhost:8000

## 설계 문서
- 설계(디자인·기능·DB)는 `design/DESIGN.md`에 있다. **작업 전에 반드시 읽고** 설계에 맞게 작업한다.
- 설계와 다르게 구현하거나 새 결정을 내렸다면, 사용자에게 확인한 뒤 `design/DESIGN.md`에 반영한다.
- `design/`은 `.gitignore` 대상이다. 검색 도구가 무시할 수 있으니 경로로 직접 읽고, 절대 커밋하지 않는다.
- 세션 끝 정리는 `/design-update` 스킬을 사용한다.

## 규칙
- 응답은 한국어로.
- `config.js`에는 브라우저에 공개돼도 되는 값만 넣는다(service_role 키 금지).

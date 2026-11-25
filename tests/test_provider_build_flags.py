from fastapi.testclient import TestClient

from app.main import app, templates


def test_disabled_provider_sign_in_options_are_not_rendered(monkeypatch):
    for name in ("ENABLE_ANTIGRAVITY", "ENABLE_CLAUDE", "ENABLE_CODEX"):
        monkeypatch.setenv(name, "false")

    response = TestClient(app).get("/")

    assert response.status_code == 200
    for action in ("antigravity", "claude", "codex"):
        assert f"connectProvider('{action}')" not in response.text
    assert "Connect Antigravity" not in response.text
    assert "Select how to authenticate with Claude Agent SDK." not in response.text
    assert "Select how to authenticate with Codex / OpenAI." not in response.text
    assert 'placeholder="AWS Access Key ID"' not in response.text
    assert 'placeholder="AWS Secret Access Key"' not in response.text
    assert "GitHub Copilot" in response.text


def test_provider_options_default_to_enabled(monkeypatch):
    for name in ("ENABLE_ANTIGRAVITY", "ENABLE_CLAUDE", "ENABLE_CODEX"):
        monkeypatch.delenv(name, raising=False)

    response = TestClient(app).get("/")

    assert response.status_code == 200
    for action in ("antigravity", "claude", "codex"):
        assert f"connectProvider('{action}')" in response.text
    assert "Connect Antigravity" in response.text
    assert "Select how to authenticate with Claude Agent SDK." in response.text
    assert "Select how to authenticate with Codex / OpenAI." in response.text
    assert 'placeholder="AWS Access Key ID"' in response.text
    assert 'placeholder="AWS Secret Access Key"' in response.text


def test_optional_provider_cards_are_omitted_from_the_connect_panel():
    context = {
        "enable_antigravity": False,
        "enable_claude": False,
        "enable_codex": False,
    }

    for template_name in ("partials/output_panel.html", "partials/sidebar.html"):
        rendered = templates.env.get_template(template_name).render(**context)

        assert "Google Antigravity" not in rendered
        assert "Claude Agent</h3>" not in rendered
        assert "Codex SDK" not in rendered

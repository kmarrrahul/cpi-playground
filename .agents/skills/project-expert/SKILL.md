---
name: project-expert
description: Technical context for CPI Playground's FastAPI backend and Groovy/XSLT editor UI.
---

# CPI Playground project

CPI Playground is a FastAPI application with a Jinja2/Alpine.js frontend.

## Application structure

- `app/main.py` creates the FastAPI application, mounts static assets, and registers routers.
- `app/routers/` contains the health/version, auth, skills, and AI-agent APIs.
- `app/templates/index.html` composes the three-pane editor UI and its partials.
- `app/static/js/mixins/transformation.js` owns the input, transformation, and output editors.
- `app/skills/` contains bundled agent skills and skill-management support.

## Transformation UI

The header switches between Groovy and XSLT modes while preserving each mode's editor contents. The input, transformation logic, and output panes share the same layout in either mode. The execution button is intentionally a placeholder: do not assume there is a Groovy or XSLT execution API until one is added.

## AI features

AI provider setup, skills, and agent session routes are existing features. Keep changes to those workflows separate from adding transformation execution endpoints.

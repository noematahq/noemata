---
title: 'Introducing Noemata: agent-native Observability'
description: "Agents have progressed in a way that allows us to reshape the Observability experience. Noemata's agent-friendly, expressive API powers UIs and workflows that adjust to what you need."
date: 2026-12-08
thumbnail: ../../assets/blog/introducing-noemata/introducing.png
hero: ../../assets/blog/introducing-noemata/introducing-hero.png
---

When I joined [Elastic](https://www.elastic.co/) over seven years ago, I started out working on our APM app. It was the result of an acquisition (colloquially called "joining forces") of [Opbeat](https://www.elastic.co/blog/welcome-opbeat-to-the-elastic-family). One thing I remember is the tension between trying to provide a curated experience for users (the Opbeat way of thinking), and working for a company whose product _is_ the database (the Elastic way of thinking). Making things "just work" when you're building on top of a database is incredibly hard - there can be no assumptions about how data is stored, how it's collected, or what the current user can access. We spent much of those years trying to be less of a platform, and more of a product.

A few years back I ended up working on some projects that changed my perspective - one of them being the AI Assistant. It made me realize that people use Elastic _because_ it's a platform. They _want_ to control how data is stored and how it's accessed. They want to have a single pane of glass - centralize not just their Observability data, but also their security events, business KPIs, or their documentation.

Many products today will give you one of two things:

- A curated experience, where it's easy to get started, things "just work" and you don't have to worry about maintenance, but you're limited to what the product offers out of the box;
- A platform, where you can store any data you want to, and build dashboards and alerts against it, but your experiences feel static, complicated, and you're constantly worrying about things breaking when you change your data.

## Introducing Noemata

Earlier this year I left Elastic, and set out to build Noemata, because I think we can do better, and we no longer have to make this choice:

- OpenTelemetry has standardized and commoditized collection of data, meaning that you can go to any vendor with your existing instrumentation, making the "onboarding problem" much smaller;
- OLAP databases (like ClickHouse, DuckDB and Apache Doris) are getting increasingly better at covering not just metrics, traces and logs, but also transactional/business data, which makes it more feasible to have your data in a single place;
- Agents are good enough to autonomously build dashboards, workflows and investigations, making it easier to build an experience that is centered around how your data is organized, instead of the inverse.

Noemata is built from the ground up with that in mind:

- It supports ClickHouse, the fastest Observability database, and implementations for DuckDB and Apache Doris are on the roadmap;
- Everything in Noemata is controlled through JSON files and revisions, which makes it easy for agents to understand how your data is organized, and to make changes in a way that is reviewable, verifiable, and can be easily undone with a rollback;
- It allows you to configure entities, their signals, SLOs, UIs and workflows through _frames_, and automatically associates alerts and change events with those entities;
- It works with your local harness, allowing you to incorporate your own agent into workflows or in the app.

Noemata ships with built-in support for OpenTelemetry and its Semantic Conventions. It also includes integrations for Claude Code, Codex, ClickHouse and more. Get started now:

`$ npx noemata init`

If you just want to see a demo, `npx noemata demo` will spin up a local Kubernetes cluster that runs the OpenTelemetry demo. It will automatically open up Noemata in the browser.

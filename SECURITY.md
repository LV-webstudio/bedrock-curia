# Security policy

## Scope
This repository is a demonstration with **synthetic data** (a fictional studio). It is not a production system and holds no real customer data, credentials or AWS account identifiers.

## Reporting a vulnerability
Please **do not open a public issue** for a security problem. Use GitHub's private vulnerability reporting ("Report a vulnerability" in the *Security* tab) and include: what you found, how to reproduce it and the impact. We aim to answer within 7 days.

## What we consider in scope
- A way to make a tool run that the Cedar policies should deny (bypass of the interceptor, forged context, permission laundering).
- A way to exceed the permissions boundary `curia-limite` or to reach data outside `demo/`.
- A secret or an account identifier committed to the repository or its history.
- A way to defeat the spending brake.

## Out of scope
Findings that need credentials you were not given, denial of service against your own account, and anything about AWS services themselves (report those to AWS).

## Deploying
The deploy and delete scripts are meant to be run by a person with their own profile, never as root. Do not run them from automation. Never commit keys, tokens or account identifiers.

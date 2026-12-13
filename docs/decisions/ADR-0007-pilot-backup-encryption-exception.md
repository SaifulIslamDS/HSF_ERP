# ADR-0007: Temporary Backup-Encryption Exception for the Pre-Pilot Dump

**Status:** Accepted, time-limited exception  
**Decision date:** 13 December 2026  
**Decision owner:** HSF owner (explicit instruction in the current project conversation)  
**Review trigger:** before any institutional, personal, clinical, financial or donor data onboarding

## Context

The pre-pilot backup `HSF_ERP_PrePilot_20261212.dump` is held at
`D:\MyProjects\Backups\HSF_ERP\`. The owner has confirmed that both `C:` and
`D:` are unencrypted. The backup contains no institutional or personal data: it
is a schema-only pre-COM dump. Its integrity and recovery path are already
verified:

- 389,323 bytes;
- SHA-256 `D740E9FF23DACF5458C16CD08508535956C4A33D1BE56EBE64C497B527A32B12`;
- isolated restore rehearsal: 15 PASS / 0 FAIL.

Volume-encryption status could not be read without elevation; the owner has
now confirmed the volumes are unencrypted and accepted a temporary exception.

## Decision

Encryption of the current pre-pilot backup is deferred. The exception applies
only to `HSF_ERP_PrePilot_20261212.dump` and does not extend to any later dump,
export, attachment or dataset.

The exception ends before institutional data onboarding. No real student,
patient, staff, payroll, donor, safeguarding, financial or identity data may be
stored on an unencrypted volume, and no production dump may be created under
this exception.

## Consequences and conditions

- Encryption is not a current hosted-migration blocker.
- The backup must stay on owner-controlled storage and must not be copied into
  Git, chat, object storage or any shared location.
- Before the first institutional dataset is onboarded, the owner must either
  enable volume encryption or place backups and exports in an approved
  encrypted container, and record the new evidence.
- Any future backup taken after this exception lapses requires verified
  encryption.

## References

- [Hosted migration package](../codex/HOSTED-MIGRATION-PACKAGE.md)
- [Current status](../CURRENT-STATUS.md)

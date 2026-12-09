# Architecture overview

Jackhammer separates project identification, provenance, evidence, admission, activation, execution, accounting and recovery. Content integrity and provenance are distinct: a digest identifies exact bytes but does not prove origin, safety or approval.

Stage 1 is the historical monitoring foundation. Stage 2 is the controlled offline execution and accounting foundation. Continuous Commander develops candidate coordination and evidence lifecycle. Independent QA provides a separate verification track. A native bridge is part of the engineering direction and remains unqualified.

The intended lifecycle is: owner-defined scope -> identified candidate -> bounded verification -> independent review -> explicit approval -> qualified release. Sensitive activation and production operations remain disabled. Historical offline evidence does not establish Windows qualification, real provider behavior, or independent production infrastructure.

Security principles: least privilege, explicit authorization, fail-closed behavior, bounded execution, integrity verification, evidence retention, independently reviewed recovery, and separation of test and production environments. Detailed internal security implementation, deployment settings and unresolved security findings are not distributed in this edition.

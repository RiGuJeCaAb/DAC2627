"""Migração 015 · v1.10.2 · password nova com mínimo de 15 carateres, como o serviço de hash.

Corre sobre src/ depois da m014 e é idempotente: correr de novo não muda nada.

    python -m tools.migracoes.m015_v1_10_2_password_15

O serviço de hash passou a recusar em /api/hash passwords com menos de 15 carateres (NIST SP 800-63B, revisão 4,
quando a password é o único fator). O ecrã Conta ainda deixava avançar com 8 a 14 carateres, e o utilizador via
o erro genérico do fluxo em vez da regra. Esta migração alinha os textos e as validações do scrL4Conta com o
mínimo de 15. O fluxo DAC2627_Utilizador_DefinirPassword é alinhado em dataverse/revisao_fluxos.js. O máximo de
128 não muda e o início de sessão também não, por isso as passwords já guardadas continuam a entrar.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

from tools.dac import projeto, yamlio

VERSAO = "1.10.2"

# (texto antigo, texto novo) aplicados só dentro das propriedades do scrL4Conta
TROCAS: list[tuple[str, str]] = [
    ('"Definir a password (mínimo 8 caracteres)"', '"Definir a password (mínimo 15 caracteres)"'),
    ("Len(txtL4dUtilPassword.Text) < 8,", "Len(txtL4dUtilPassword.Text) < 15,"),
    ('"Nova password (8 a 128 caracteres)"', '"Nova password (15 a 128 caracteres)"'),
    ("Len(txtL4dPassNova.Text) < 8 ||", "Len(txtL4dPassNova.Text) < 15 ||"),
    ('"A nova password tem de ter entre 8 e 128 caracteres."',
     '"A nova password tem de ter entre 15 e 128 caracteres."'),
]


def _trocar(no):
    if isinstance(no, dict):
        for k, v in no.items():
            no[k] = _trocar(v)
        return no
    if isinstance(no, list):
        return [_trocar(v) for v in no]
    if isinstance(no, str):
        for antigo, novo in TROCAS:
            no = no.replace(antigo, novo)
        return no
    return no


def migrar_documento(doc: dict) -> None:
    if "App" in doc:
        p = doc["App"]["Properties"]
        atual = re.search(r'nfVersao = "([0-9.]+)"', str(p.get("Formulas") or ""))
        if not atual or tuple(map(int, atual.group(1).split("."))) < tuple(map(int, VERSAO.split("."))):
            p["Formulas"] = re.sub(r'nfVersao = "[0-9.]+";', f'nfVersao = "{VERSAO}";', str(p["Formulas"]))
        return
    ecras = doc.get("Screens") or {}
    if "scrL4Conta" in ecras:
        _trocar(ecras["scrL4Conta"])


def main(raiz: Path = projeto.RAIZ) -> int:
    mudados = 0
    for f in projeto.ficheiros_src(raiz):
        antes = f.read_text(encoding="utf-8")
        d = yamlio.ler(f)
        migrar_documento(d)
        depois = yamlio.escrever_texto(d)
        if depois != antes:
            f.write_text(depois, encoding="utf-8")
            mudados += 1
            print("migrado:", f.relative_to(raiz))
    print(f"m015: {mudados} ficheiro(s) alterado(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

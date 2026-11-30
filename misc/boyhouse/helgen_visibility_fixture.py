"""Generate a disposable quest that toggles only the original MQ101 enable root."""
from argparse import ArgumentParser
from pathlib import Path
import struct

from helgen_wagon import HORSES
from test_quest_catalog import field, group, record
from test_quest_dependencies import make_pex, make_vmad, string, vmad_object, vmad_script


def write_fixture(data):
    name = "BoyhouseWagonVisibilityProbe"
    # Deliberately distinct from MQ101. No vanilla scripts or records are
    # overridden. Buttons, parties and clients cannot invoke this test quest.
    stages = ((10, "Enable"), (20, "Disable"), (30, "Enable"), (40, "Disable"))
    program = make_pex(name, "Quest", variables={"::Horse_var": "ObjectReference"},
                       props={"Horse": "ObjectReference"}, funcs=[
        {"name": "Run" + method, "types": {"unused": "None"}, "code": [
            (23, [(2, method), (1, "::Horse_var"), (1, "unused"), (3, 1), (5, 0)]),
            (26, [(0, None)]),
        ]} for method in ("Enable", "Disable")
    ])
    tail = struct.pack("<BH", 2, len(stages)) + string(name) + b"".join(
        struct.pack("<IIB", index, 0, 1) + string(name) + string("Run" + method)
        for index, method in stages) + struct.pack("<H", 0)
    binding = make_vmad([vmad_script(name, [("Horse", 1, 1, vmad_object(HORSES[0]))])], tail=tail)
    fields = [field(b"EDID", name.encode() + b"\0"), field(b"VMAD", binding),
              field(b"DNAM", struct.pack("<HBBII", 0, 0, 65, 0, 0)), field(b"NEXT", b"")]
    for index, _ in stages:
        fields.extend([field(b"INDX", struct.pack("<HBB", index, 0, 0)), field(b"QSDT", b"\0")])
    fields.append(field(b"ANAM", bytes(4)))
    header = record(b"TES4", body=field(b"HEDR", struct.pack("<fII", 1.7, 2, 0x801)) +
                    field(b"MAST", b"Skyrim.esm\0") + field(b"DATA", bytes(8)))
    # Plugin-local slot 1 follows its only master, Skyrim.esm.
    plugin = header + group(record(b"QUST", 0x01000800, b"".join(fields)))
    with (data / "BoyhouseWagonVisibilityProbe.esp").open("xb") as stream:
        stream.write(plugin)
    with (data / "scripts" / (name + ".pex")).open("xb") as stream:
        stream.write(program)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    write_fixture(parser.parse_args().data)

#include "libespm/QuestScriptData.h"
#include "libespm/CombineBrowser.h"
#include "libespm/GroupHeader.h"
#include "libespm/RecordHeaderAccess.h"
#include "libespm/SharedDialogueResponse.h"
#include <cstring>
#include <stdexcept>
#include <string_view>

namespace espm {
namespace {
class Cursor
{
public:
  Cursor(const uint8_t* bytes_, size_t size_)
    : bytes(bytes_)
    , size(size_)
  {
  }
  size_t Remaining() const { return size - offset; }
  [[noreturn]] void Fail(const char* reason) const
  {
    throw std::runtime_error("Invalid quest VMAD at byte " +
                             std::to_string(offset) + ": " + reason);
  }
  template <class T>
  T Read()
  {
    if (Remaining() < sizeof(T))
      Fail("truncated value");
    T value;
    std::memcpy(&value, bytes + offset, sizeof(T));
    offset += sizeof(T);
    return value;
  }
  std::string String()
  {
    const auto length = Read<uint16_t>();
    if (Remaining() < length)
      Fail("truncated string");
    std::string value(reinterpret_cast<const char*>(bytes + offset), length);
    offset += length;
    return value;
  }
  void Header(uint16_t version, uint16_t format)
  {
    if (version < 4 || version > 5)
      Fail("unsupported VMAD version");
    if (format != 1 && format != 2)
      Fail("unsupported object format");
  }
  QuestScriptValue Object(uint16_t format)
  {
    QuestScriptValue value;
    value.type = 1;
    if (format == 1) {
      value.formId = Read<uint32_t>();
      value.alias = Read<uint16_t>();
      Read<uint16_t>();
    } else {
      Read<uint16_t>();
      value.alias = Read<uint16_t>();
      value.formId = Read<uint32_t>();
    }
    return value;
  }
  QuestScriptValue Value(uint8_t type, uint16_t format)
  {
    QuestScriptValue value;
    value.type = type;
    switch (type) {
      case 0:
        break; // Removed property with no payload; retained as metadata.
      case 1:
        return Object(format);
      case 2:
        value.text = String();
        break;
      case 3:
        value.integer = Read<int32_t>();
        break;
      case 4:
        value.real = Read<float>();
        break;
      case 5: {
        const auto boolean = Read<uint8_t>();
        if (boolean > 1)
          Fail("invalid boolean");
        value.boolean = boolean != 0;
        break;
      }
      case 11:
      case 12:
      case 13:
      case 14:
      case 15: {
        const auto count = Read<uint32_t>();
        if (count > Remaining() || count > 1000000)
          Fail("invalid array length");
        for (uint32_t i = 0; i < count; ++i)
          value.elements.push_back(Value(type - 10, format));
        break;
      }
      default:
        Fail("unsupported property type");
    }
    return value;
  }
  std::vector<QuestScript> Scripts(uint16_t format)
  {
    std::vector<QuestScript> scripts;
    const auto count = Read<uint16_t>();
    for (uint32_t i = 0; i < count; ++i) {
      QuestScript script;
      script.name = String();
      script.status = Read<uint8_t>();
      if (script.status > 3)
        Fail("unsupported script flags");
      const auto properties = Read<uint16_t>();
      for (uint32_t p = 0; p < properties; ++p) {
        QuestScriptProperty prop;
        prop.name = String();
        const auto type = Read<uint8_t>();
        prop.status = Read<uint8_t>();
        if (prop.status > 3)
          Fail("unsupported property flags");
        if (!type && prop.status != 3)
          Fail("active property has no type");
        prop.value = Value(type, format);
        script.properties.push_back(std::move(prop));
      }
      scripts.push_back(std::move(script));
    }
    return scripts;
  }

private:
  const uint8_t* bytes;
  size_t size, offset = 0;
};
}

QuestScriptData QuestScriptData::Parse(const uint8_t* bytes, size_t size,
                                       bool allowQuestFragments)
{
  if (!bytes || size > 64 * 1024 * 1024)
    throw std::runtime_error("Invalid VMAD buffer");
  Cursor cursor(bytes, size);
  QuestScriptData result;
  result.version = cursor.Read<uint16_t>();
  result.objectFormat = cursor.Read<uint16_t>();
  cursor.Header(result.version, result.objectFormat);
  result.scripts = cursor.Scripts(result.objectFormat);
  if (!cursor.Remaining())
    return result;
  if (!allowQuestFragments)
    cursor.Fail("unexpected fragment tail on a simple binding");
  result.hasFragments = true;
  result.bindVersion = cursor.Read<uint8_t>();
  if (result.bindVersion != 2)
    cursor.Fail("unsupported fragment binding version");
  const auto count = cursor.Read<uint16_t>();
  result.fileName = cursor.String();
  for (uint32_t i = 0; i < count; ++i) {
    Fragment fragment;
    fragment.stage = cursor.Read<uint32_t>();
    fragment.logEntry = cursor.Read<uint32_t>();
    fragment.flags = cursor.Read<uint8_t>();
    fragment.script = cursor.String();
    fragment.function = cursor.String();
    result.fragments.push_back(std::move(fragment));
  }
  const auto aliasCount = cursor.Read<uint16_t>();
  for (uint32_t i = 0; i < aliasCount; ++i) {
    Alias alias;
    alias.object = cursor.Object(result.objectFormat);
    alias.version = cursor.Read<uint16_t>();
    alias.objectFormat = cursor.Read<uint16_t>();
    cursor.Header(alias.version, alias.objectFormat);
    alias.scripts = cursor.Scripts(alias.objectFormat);
    result.aliases.push_back(std::move(alias));
  }
  if (cursor.Remaining())
    cursor.Fail("unexpected trailing data");
  return result;
}

QuestScriptData QuestScriptData::Read(const RecordHeader* quest,
                                      CompressedFieldsCache& cache)
{
  if (!quest || quest->GetType() != "QUST")
    throw std::invalid_argument("Expected a quest record");
  QuestScriptData result;
  bool found = false;
  RecordHeaderAccess::IterateFields(
    quest,
    [&](const char* tag, uint32_t size, const char* data) {
      if (std::memcmp(tag, "VMAD", 4))
        return;
      if (found)
        throw std::runtime_error("Duplicate quest VMAD field");
      found = true;
      result = Parse(reinterpret_cast<const uint8_t*>(data), size);
    },
    cache);
  return result;
}

QuestScriptData QuestScriptData::ReadSimple(const RecordHeader* record,
                                            CompressedFieldsCache& cache)
{
  if (!record || record->GetType() == "QUST" || record->GetType() == "INFO" ||
      record->GetType() == "SCEN" || record->GetType() == "PACK" ||
      record->GetType() == "PERK")
    throw std::invalid_argument("Expected a nonfragmented script record");
  QuestScriptData result;
  bool found = false;
  RecordHeaderAccess::IterateFields(
    record,
    [&](const char* tag, uint32_t size, const char* data) {
      if (std::memcmp(tag, "VMAD", 4))
        return;
      if (found)
        throw std::runtime_error("Duplicate object VMAD field");
      found = true;
      result = Parse(reinterpret_cast<const uint8_t*>(data), size, false);
    },
    cache);
  return result;
}

DialogueEndFragment DialogueEndFragment::Parse(const uint8_t* bytes,
                                               size_t size)
{
  if (!bytes || !size || size > 64 * 1024 * 1024)
    throw std::runtime_error("Invalid INFO VMAD buffer");
  Cursor cursor(bytes, size);
  const auto version = cursor.Read<uint16_t>();
  const auto format = cursor.Read<uint16_t>();
  cursor.Header(version, format);
  auto scripts = cursor.Scripts(format);
  if (scripts.size() != 1 || scripts.front().name.empty() ||
      scripts.front().status || !scripts.front().properties.empty() ||
      cursor.Read<uint8_t>() != 2 || cursor.Read<uint8_t>() != 2)
    cursor.Fail("expected a single dialogue end fragment");
  const auto file = cursor.String();
  if (file != scripts.front().name || cursor.Read<uint8_t>() != 1 ||
      cursor.String() != file)
    cursor.Fail("dialogue fragment binding mismatch");
  auto function = cursor.String();
  if (function.empty() || cursor.Remaining())
    cursor.Fail("invalid dialogue end function");
  return { std::move(scripts.front()), std::move(function) };
}
}

namespace espm {
SharedDialogueResponse SharedDialogueResponse::Read(
  const CombineBrowser& browser, const LookupResult& owner,
  CompressedFieldsCache& cache)
{
  const auto valid = [](const LookupResult& r, const char* type) {
    return r.rec && !r.rec->IsDeleted() && !(r.rec->GetFlags() & 0x1000) &&
      r.rec->GetType().ToString() == type;
  };
  if (!valid(owner, "INFO") ||
      browser.LookupById(owner.ToGlobalId(owner.rec->GetId())).rec !=
        owner.rec)
    throw std::runtime_error("Invalid shared response owner");
  const auto fields = [&](const LookupResult& r, auto inspect) {
    RecordHeaderAccess::IterateFields(
      r.rec,
      [&](const char* tag, uint32_t n, const char* p) {
        inspect(std::string_view(tag, 4), n, p);
      },
      cache);
  };
  const auto word = [](uint32_t n, const char* p) {
    if (n != 4)
      throw std::runtime_error("Invalid shared response field");
    uint32_t x;
    std::memcpy(&x, p, 4);
    return x;
  };
  SharedDialogueResponse result;
  bool ownData = false;
  fields(owner, [&](auto tag, uint32_t n, const char* p) {
    if (tag == "DNAM") {
      const auto raw = word(n, p);
      if (!raw || result.info)
        throw std::runtime_error("Invalid shared response link");
      result.info = owner.ToGlobalId(raw);
      if (!result.info)
        throw std::runtime_error("Unresolved shared response link");
    } else if (tag == "TRDT" || tag == "NAM1" || tag == "NAM2" ||
               tag == "NAM3") {
      ownData = true;
    }
  });
  if (!result.info || ownData)
    throw std::runtime_error("Missing or mixed shared response");
  const auto source = browser.LookupById(result.info);
  if (!valid(source, "INFO") || source.rec == owner.rec)
    throw std::runtime_error("Missing or circular shared response source");
  uint32_t topicId = 0;
  for (const auto* group : browser.GetParentGroupsEnsured(source.rec)) {
    uint32_t raw;
    if (group->GetParentDIAL(raw)) {
      if (topicId || !raw)
        throw std::runtime_error("Ambiguous shared response topic");
      topicId = source.ToGlobalId(raw);
    }
  }
  const auto topic = browser.LookupById(topicId);
  if (!valid(topic, "DIAL"))
    throw std::runtime_error("Missing shared response topic");
  bool data = false, signature = false, owningQuest = false;
  fields(topic, [&](auto tag, uint32_t n, const char* p) {
    if (tag == "DATA") {
      if (data || (word(n, p) & 0xffffu) != 0x700u)
        throw std::runtime_error("Expected Misc dialogue response data");
      data = true;
    } else if (tag == "SNAM") {
      if (signature || n != 4 || std::memcmp(p, "IDAT", 4))
        throw std::runtime_error("Expected shared response dialogue subtype");
      signature = true;
    } else if (tag == "QNAM") {
      const auto raw = word(n, p);
      if (owningQuest || !raw ||
          !valid(browser.LookupById(topic.ToGlobalId(raw)), "QUST"))
        throw std::runtime_error("Invalid shared response parent quest");
      owningQuest = true;
    }
  });
  if (!data || !signature || !owningQuest)
    throw std::runtime_error("Incomplete shared response topic");
  uint32_t entries = 0;
  fields(source, [&](auto tag, uint32_t n, const char* p) {
    if (tag == "DNAM")
      throw std::runtime_error("Nested shared response link");
    if (tag == "TRDT") {
      if (n != 24 || entries != result.lines || entries >= 64)
        throw std::runtime_error("Malformed shared dialogue response list");
      ++entries;
    } else if (tag == "NAM1") {
      if (!word(n, p) || entries != ++result.lines)
        throw std::runtime_error("Missing localized shared response");
    }
  });
  if (!entries || entries != result.lines)
    throw std::runtime_error("Incomplete localized shared response list");
  return result;
}
}

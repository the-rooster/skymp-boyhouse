#pragma once
#include <optional>

// Message-local extension. Binary streams omit absent trailing data so older
// peers keep their exact packets. JSON archives already support missing keys.
template <class Archive, class T>
void SerializeTrailingField(Archive& archive, const char* key, std::optional<T>& value)
{
  if constexpr (requires { archive.TrailingField(key, value); })
    archive.TrailingField(key, value);
  else
    archive.Serialize(key, value);
}

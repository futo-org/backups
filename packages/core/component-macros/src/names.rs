use syn::{Error, LitStr, Result};

#[derive(Clone, Copy)]
pub enum Case {
    Camel,
    Pascal,
    Snake,
    ScreamingSnake,
    Kebab,
    Lower,
}

impl Case {
    pub fn parse(name: &LitStr) -> Result<Self> {
        match name.value().as_str() {
            "camelCase" => Ok(Self::Camel),
            "PascalCase" => Ok(Self::Pascal),
            "snake_case" => Ok(Self::Snake),
            "SCREAMING_SNAKE_CASE" => Ok(Self::ScreamingSnake),
            "kebab-case" => Ok(Self::Kebab),
            "lowercase" => Ok(Self::Lower),
            _ => Err(Error::new_spanned(name, "unknown case")),
        }
    }

    pub fn apply(self, identifier: &str) -> String {
        let words = words(identifier);
        match self {
            Self::Camel => {
                let mut camel = words.iter().map(|word| capitalized(word)).collect::<String>();
                if let Some(first) = words.first() {
                    camel.replace_range(..first.len(), first);
                }
                camel
            }
            Self::Pascal => words.iter().map(|word| capitalized(word)).collect(),
            Self::Snake => words.join("_"),
            Self::ScreamingSnake => words.join("_").to_uppercase(),
            Self::Kebab => words.join("-"),
            Self::Lower => words.concat(),
        }
    }
}

pub fn local(name: &str) -> syn::Ident {
    syn::Ident::new(name, proc_macro2::Span::mixed_site())
}

pub fn camel(identifier: &syn::Ident) -> String {
    Case::Camel.apply(&plain(identifier))
}

pub fn plain(identifier: &syn::Ident) -> String {
    let name = identifier.to_string();
    name.strip_prefix("r#").map(str::to_owned).unwrap_or(name)
}

fn words(identifier: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    let mut starts_word = true;
    for character in identifier.chars() {
        if character == '_' {
            starts_word = true;
            continue;
        }
        if starts_word || character.is_uppercase() {
            words.push(String::new());
        }
        starts_word = false;
        if let Some(word) = words.last_mut() {
            word.extend(character.to_lowercase());
        }
    }
    words
}

fn capitalized(word: &str) -> String {
    let mut characters = word.chars();
    characters.next().map(|first| first.to_uppercase().chain(characters).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::Case;

    #[test]
    fn converts_rust_names() {
        assert_eq!(Case::Camel.apply("get_by_user_type"), "getByUserType");
        assert_eq!(Case::Camel.apply("sha256_hex"), "sha256Hex");
        assert_eq!(Case::Camel.apply("id"), "id");
        assert_eq!(Case::Snake.apply("RateLimited"), "rate_limited");
        assert_eq!(Case::Kebab.apply("DeleteRepository"), "delete-repository");
        assert_eq!(Case::Lower.apply("Web"), "web");
    }
}

use featherpad_lib::services::git::{git_binary_name, read_status, GitRootInput};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

fn find_git() -> PathBuf {
    if let Some(path_var) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&path_var) {
            let candidate = directory.join(git_binary_name());
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    #[cfg(windows)]
    {
        for candidate in [
            PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"),
            PathBuf::from(r"C:\Program Files\Git\bin\git.exe"),
            PathBuf::from(r"C:\Program Files (x86)\Git\cmd\git.exe"),
        ] {
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    panic!("git executable is required for git_status integration tests");
}

fn run_git(git: &Path, cwd: &Path, args: &[&str]) {
    let output = Command::new(git)
        .current_dir(cwd)
        .args(args)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn reads_modified_staged_untracked_and_ignored_states_with_scope_filtering() {
    let git = find_git();
    let unique = format!("featherpad-git-status-{}", uuid::Uuid::new_v4());
    let base = std::env::temp_dir().join(unique);
    let repo = base.join("repo");
    let src = repo.join("src");
    fs::create_dir_all(&src).unwrap();
    run_git(&git, &repo, &["init", "-b", "main"]);
    run_git(&git, &repo, &["config", "user.name", "FeatherPad Test"]);
    run_git(
        &git,
        &repo,
        &["config", "user.email", "test@example.invalid"],
    );
    run_git(&git, &repo, &["config", "core.autocrlf", "false"]);
    fs::write(repo.join(".gitignore"), "ignored.log\nignored-dir/\n").unwrap();
    fs::write(repo.join("tracked.txt"), "tracked\n").unwrap();
    fs::write(src.join("inside.txt"), "inside\n").unwrap();
    run_git(&git, &repo, &["add", "."]);
    run_git(&git, &repo, &["commit", "-m", "initial"]);

    fs::write(repo.join("tracked.txt"), "tracked changed\n").unwrap();
    fs::write(repo.join("new.txt"), "new\n").unwrap();
    fs::write(repo.join("ignored.log"), "ignored\n").unwrap();
    fs::create_dir_all(repo.join("ignored-dir/nested")).unwrap();
    fs::write(repo.join("ignored-dir/nested/a.txt"), "ignored\n").unwrap();
    fs::write(repo.join("staged.txt"), "staged\n").unwrap();
    run_git(&git, &repo, &["add", "staged.txt"]);
    fs::write(src.join("inside.txt"), "inside changed\n").unwrap();

    let roots = vec![GitRootInput {
        grant_id: "root".into(),
        path: repo.clone(),
    }];
    let snapshot = read_status(&git, &roots).unwrap();
    assert!(snapshot.available);
    let entry = |path: &str| {
        snapshot
            .entries
            .iter()
            .find(|entry| entry.path == path)
            .unwrap_or_else(|| panic!("missing status entry {path}"))
    };
    let tracked = entry("tracked.txt");
    assert_eq!(tracked.index, "unmodified");
    assert_eq!(tracked.worktree, "modified");
    let new = entry("new.txt");
    assert_eq!(new.worktree, "untracked");
    let staged = entry("staged.txt");
    assert_eq!(staged.index, "added");
    assert_eq!(staged.worktree, "unmodified");
    let ignored = entry("ignored.log");
    assert!(ignored.ignored);
    let ignored_dir = entry("ignored-dir");
    assert!(ignored_dir.ignored && ignored_dir.directory);
    assert!(snapshot
        .entries
        .iter()
        .any(|entry| entry.path == "src/inside.txt" && entry.worktree == "modified"));

    let scoped_roots = vec![GitRootInput {
        grant_id: "src".into(),
        path: src.clone(),
    }];
    let scoped = read_status(&git, &scoped_roots).unwrap();
    assert_eq!(scoped.entries.len(), 1);
    assert_eq!(scoped.entries[0].root_id, "src");
    assert_eq!(scoped.entries[0].path, "inside.txt");
    assert_eq!(scoped.entries[0].worktree, "modified");

    let _ = fs::remove_dir_all(base);
}

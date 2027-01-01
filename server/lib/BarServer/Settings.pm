package BarServer::Settings;
# What the owner of the server chose, kept in settings.conf next to this program.

use v5.34;
use warnings;
use feature 'signatures';
no warnings 'experimental::signatures';

use Digest::SHA 'sha256_hex';
use Exporter 'import';
use Time::HiRes ();

our @EXPORT_OK = qw(LOBBY_PORT DOWNLOAD_PORT load_settings save_settings create_settings create_key is_player_name);

# The files that the join page of the website creates rely on these, and the start-server scripts open
# them in the firewall together with 8452, where SPADS runs the games.
use constant { LOBBY_PORT => 8200, DOWNLOAD_PORT => 8201 };

my @REQUIRED = qw(owner friends_key upload_key);

sub is_player_name($name) { return $name =~ /^[A-Za-z0-9_]{2,20}$/ }

sub create_settings($owner) {
    return { owner => $owner, friends_key => create_key(), upload_key => create_key(), address => '' };
}

# Keys travel in links, so they use letters and digits only.
sub create_key() {
    my $noise = join '/', Time::HiRes::time(), $$, {}, map { rand } 1 .. 8;
    if (open my $source, '<:raw', '/dev/urandom') {
        read $source, my $bytes, 32;
        $noise .= $bytes;
    }
    elsif ($^O eq 'MSWin32') {
        $noise .= `powershell -NoProfile -Command "[guid]::NewGuid().ToString() + [guid]::NewGuid()"`;
    }
    return substr sha256_hex($noise), 0, 20;
}

sub load_settings($file) {
    return undef unless -f $file;
    open my $handle, '<', $file or die "cannot read $file: $!\n";
    my %settings = (address => '');
    while (my $line = <$handle>) {
        $settings{$1} = $2 if $line =~ /^\s*(\w+)\s*=\s*(.*?)\s*$/;
    }
    for my $name (@REQUIRED) {
        die "$file has no value for $name; delete the file to start over\n" unless length($settings{$name} // '');
    }
    die "$file: owner must have 2 to 20 letters, digits or _\n" unless is_player_name($settings{owner});
    return \%settings;
}

sub save_settings($file, $settings) {
    open my $handle, '>', $file or die "cannot write $file: $!\n";
    print {$handle} <<"END";
# Your player name. This player may change everything in the room.
owner = $settings->{owner}

# Only players whose join link has this key can log in. Change it to lock everyone out, then send new links.
friends_key = $settings->{friends_key}

# Whoever has this key can add maps.
upload_key = $settings->{upload_key}

# The internet address or domain of this server. Leave it empty to detect it.
address = $settings->{address}
END
    close $handle or die "cannot write $file: $!\n";
    chmod 0600, $file;
    return;
}

1;
